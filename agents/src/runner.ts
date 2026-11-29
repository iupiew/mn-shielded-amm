/**
 * Agent runner: one tick loop per agent. Each tick = read pool/balance →
 * strategy decision → execute (swap/faucet) → journal + net-worth sample.
 *
 * Net worth is marked in units of A: totalA + totalB·price + LP share of the
 * pool (reserves·lpBalance/lpSupply, both sides converted). Samples append to
 * `history/agents/<id>.jsonl` so the UI chart tab and demo results can chart
 * each strategy against the random baseline.
 * @module
 */

import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AmmApi } from 'mn-amm-api/dist/api/src/amm/api.js';
import { createNodeAmm, syncWalletCacheAsync, type NodeAmm } from 'mn-amm-api/dist/api/src/amm/node.js';
import { sdkNetworkId, type AgentNetwork } from 'mn-amm-api/dist/api/src/amm/network.js';
import type { PoolBalance, PoolState } from 'mn-amm-api/dist/api/src/amm/types.js';
import { TradeJournal, samplePrice, stateToSample } from 'mn-amm-api/dist/api/src/amm/history.js';
import {
  type Strategy,
  type StrategyContext,
  SLIPPAGE_BPS,
  maybeFaucet,
  mulberry32,
  netWorthA,
} from './strategies.js';
import { withFileLock } from './file-lock.js';
import type { AgentWallet } from './funding.js';

/**
 * Serializes on-chain actions (each one proves) across all agents. The
 * localnet proof server runs a single worker, so concurrent client proves
 * only queue — and on memory-constrained hosts (8 GB) the piled-up request
 * payloads plus the ~2 GB single-prove peak trip the kernel OOM killer,
 * which SIGKILLs the proof server mid-prove and fails every in-flight swap.
 * One prove at a time client-side keeps the peak at a single proof.
 *
 * When constructed with a `lockPath`, the gate ALSO takes a cross-process
 * mkdir lock — separate agent terminals on preprod then serialize against
 * each other, not just runners inside one process.
 */
export class ProveGate {
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly lockPath?: string, private readonly lockOpts?: { timeoutMs?: number; staleMs?: number }) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      if (this.lockPath) {
        // Waits can span minutes (a prove in flight + queueing behind it).
        return await withFileLock(this.lockPath, fn, { timeoutMs: 1_800_000, staleMs: 1_800_000, ...this.lockOpts });
      }
      return await fn();
    } finally {
      release();
    }
  }
}

export interface AgentRunnerOptions {
  readonly wallet: AgentWallet;
  readonly contract: string;
  /** localnet | preprod — picks the transport (createNodeAmm vs createPreprodAmm). */
  readonly network?: AgentNetwork;
  readonly strategy: Strategy;
  readonly journal: TradeJournal;
  readonly historyDir: string;
  /** Recent price ring shared across agents (orchestrator-owned). */
  readonly priceFeed: { recent(): readonly number[] };
  /** Shared cross-agent lock around proving actions (orchestrator-owned). */
  readonly proveGate: ProveGate;
  readonly tickMs: number;
  readonly seed: number;
  /** Display name journaled/markered instead of the id (defaults to id). */
  readonly name?: string;
  readonly log: (msg: string) => void;
  /**
   * Allow the runner to faucet itself when both sides are dust (the
   * multi-agent demo's capital model). Sessions with an explicit allocation
   * leave this off — the agent trades only what it was given.
   */
  readonly topup?: boolean;
}

export interface AgentReport {
  readonly id: string;
  readonly strategy: string;
  readonly ticks: number;
  readonly actions: number;
  readonly swaps: number;
  readonly faucets: number;
  readonly errors: number;
  readonly startWorthA: number;
  readonly endWorthA: number;
}

/** Live counters + the most recent decision — feeds live.json heartbeats. */
export interface AgentStatus {
  readonly id: string;
  readonly running: boolean;
  readonly ticks: number;
  readonly actions: number;
  readonly swaps: number;
  readonly faucets: number;
  readonly errors: number;
  readonly lastDecision: { readonly kind: string; readonly reason: string; readonly ts: number } | null;
}

export interface NetWorthSample {
  readonly ts: number;
  readonly worthA: number;
  readonly totalA: string;
  readonly totalB: string;
  readonly totalLp: string;
  readonly price: number | null;
}

export class AgentRunner {
  private readonly id: string;
  private readonly name: string;
  private readonly network: AgentNetwork;
  private readonly rng: () => number;
  private running = false;
  private node?: NodeAmm;
  private preprodAmm?: { api: AmmApi; close(): void };
  private loop?: Promise<void>;
  private readonly counters = { ticks: 0, actions: 0, swaps: 0, faucets: 0, errors: 0 };
  private startWorth = 0;
  private lastDecision: AgentStatus['lastDecision'] = null;

  constructor(private readonly opts: AgentRunnerOptions) {
    this.id = opts.wallet.id;
    this.name = opts.name ?? opts.wallet.id;
    this.network = opts.network ?? 'localnet';
    this.rng = mulberry32(opts.seed);
  }

  /** Connect to the agent's serve; throws on connection failure. */
  async connect(): Promise<void> {
    if (this.network === 'preprod') {
      const { createPreprodAmm } = await import('mn-amm-api/dist/api/src/amm/preprod.js');
      const preprod = await createPreprodAmm({
        contractAddress: this.opts.contract,
        wallet: this.opts.wallet.walletName,
        serveUrl: this.opts.wallet.serveUrl,
        storeSuffix: `_${this.id}`,
      });
      this.preprodAmm = preprod;
      this.opts.log(`[${this.name}] connected via preprod · ${this.opts.wallet.serveUrl} · ${this.opts.strategy.label}`);
      return;
    }
    this.node = await createNodeAmm({
      contractAddress: this.opts.contract,
      wallet: this.opts.wallet.walletName,
      networkId: sdkNetworkId('localnet'),
      serveUrl: this.opts.wallet.serveUrl,
      managedDir: process.env.AMM_MANAGED_DIR ?? 'contract/managed/pool',
      // Per-agent private-state store: LevelDB locks one handle per store,
      // and all agents share this process.
      storeSuffix: `_${this.id}`,
      // No spawnSync balance refresh per read: on localnet `mn balance` costs
      // ~11s of BLOCKED event loop per call, and 3 agents × 2 init reads +
      // per-tick reads starved every tick past the run window (ticks=0).
      // The cache is instead refreshed async after each action below.
      syncWallet: false,
    });
    this.opts.log(`[${this.name}] connected via ${this.opts.wallet.serveUrl} · ${this.opts.strategy.label}`);
  }

  /** Start the tick loop (non-blocking). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.tickLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop?.catch(() => undefined);
    this.node?.close();
    this.preprodAmm?.close();
    this.preprodAmm = undefined;
  }

  /**
   * Capital allocation: mint exactly the given amounts to this agent's wallet
   * via the faucet circuit, journaled as a faucet event. Called once at
   * session start, before the tick loop — the allocated coins are the entire
   * budget when `topup` is off.
   */
  async allocate(capitalA: bigint, capitalB: bigint): Promise<void> {
    const pool = await this.api().poolState();
    await this.opts.proveGate.run(() => this.api().faucet({ amountA: capitalA, amountB: capitalB }));
    this.counters.faucets += 1;
    await this.opts.journal.record({ agent: this.name, kind: 'faucet', price: samplePrice(stateToSample(pool)) ?? 0 });
    this.opts.log(`[${this.name}] allocated ${capitalA} A + ${capitalB} B`);
    await this.refreshCoins();
  }

  /** Live counters + last decision for heartbeats / `agent status`. */
  status(): AgentStatus {
    return {
      id: this.id,
      running: this.running,
      ticks: this.counters.ticks,
      actions: this.counters.actions,
      swaps: this.counters.swaps,
      faucets: this.counters.faucets,
      errors: this.counters.errors,
      lastDecision: this.lastDecision,
    };
  }

  private recordDecision(kind: string, reason: string): void {
    this.lastDecision = { kind, reason, ts: Date.now() };
  }

  async report(): Promise<AgentReport> {
    const endWorthA = await this.currentWorth().catch(() => this.startWorth);
    return {
      id: this.id,
      strategy: this.opts.strategy.id,
      ticks: this.counters.ticks,
      actions: this.counters.actions,
      swaps: this.counters.swaps,
      faucets: this.counters.faucets,
      errors: this.counters.errors,
      startWorthA: this.startWorth,
      endWorthA,
    };
  }

  private api(): AmmApi {
    if (this.preprodAmm) return this.preprodAmm.api;
    if (!this.node) throw new Error(`[${this.name}] not connected`);
    return this.node.api;
  }

  private async currentWorth(): Promise<number> {
    const [balance, pool] = await Promise.all([this.api().balance(), this.api().poolState()]);
    return netWorthA(balance, pool);
  }

  private async tickLoop(): Promise<void> {
    try {
      this.startWorth = await this.currentWorth();
      await this.sampleWorth();
    } catch (error) {
      this.opts.log(`[${this.name}] initial read failed: ${String(error).slice(0, 120)}`);
    }
    while (this.running) {
      this.counters.ticks += 1;
      try {
        await this.tick();
      } catch (error) {
        this.counters.errors += 1;
        this.opts.log(`[${this.name}] tick error: ${String(error).slice(0, 160)}`);
      }
      await new Promise((r) => setTimeout(r, this.opts.tickMs));
    }
  }

  private async tick(): Promise<void> {
    const [pool, balance] = await Promise.all([this.api().poolState(), this.api().balance()]);
    if (!pool.seeded) return;
    const ctx: StrategyContext = {
      pool,
      balance,
      price: samplePrice(stateToSample(pool)),
      recentPrices: this.opts.priceFeed.recent(),
      rng: this.rng,
    };
    // Top-up first when both sides are dust — but only in self-faucet mode
    // (the demo); allocated sessions trade only what they were given.
    if (this.opts.topup) {
      const topUp = maybeFaucet(ctx);
      if (topUp && topUp.kind === 'faucet') {
        await this.opts.proveGate.run(() =>
          this.api().faucet({ amountA: topUp.amountA, amountB: topUp.amountB }),
        );
        this.counters.faucets += 1;
        this.counters.actions += 1;
        this.recordDecision('faucet', topUp.reason);
        await this.opts.journal.record({ agent: this.name, kind: 'faucet', price: ctx.price ?? 0 });
        this.opts.log(`[${this.name}] faucet ${topUp.amountA} A+B (${topUp.reason})`);
        await this.refreshCoins();
        return;
      }
    }
    const decision = this.opts.strategy.decide(ctx);
    this.recordDecision(decision.kind, decision.reason);
    if (decision.kind !== 'swap') return;
    // Proves serialize through the shared gate: one in-flight action across
    // all agents (the localnet proof server has a single worker anyway, and
    // concurrent proves OOM a memory-constrained host).
    const result = await this.opts.proveGate.run(() =>
      this.api().swap({
        side: decision.side,
        amountIn: decision.amountIn,
        slippageBps: SLIPPAGE_BPS,
      }),
    );
    this.counters.swaps += 1;
    this.counters.actions += 1;
    const price = samplePrice(stateToSample(pool));
    await this.opts.journal.record({
      agent: this.name,
      kind: 'swap',
      side: decision.side,
      amountIn: decision.amountIn.toString(),
      amountOut: result.quote.amountOut.toString(),
      price: price ?? 0,
      txId: result.txId,
    });
    this.opts.log(`[${this.name}] ${decision.side === 'AtoB' ? 'sell A' : 'buy A'} ${decision.amountIn} (${decision.reason})`);
    await this.refreshCoins();
    await this.sampleWorth();
  }

  /**
   * Refresh the on-disk coin cache after an action. Non-blocking spawn —
   * the old spawnSync path froze every agent's event loop for ~11s per
   * read, which starved the tick loop past the run window (ticks=0 on the
   * first localnet demo). Actions settle on-chain before we get here, so
   * the next tick's balance() sees the new coins.
   */
  private async refreshCoins(): Promise<void> {
    // Preprod's coin source already runs `midnight balance --shielded` on
    // every read (readWalletCoins syncWallet: true) — an extra refresh here
    // would just double the ~20s spawn.
    if (this.network === 'preprod') return;
    await syncWalletCacheAsync(this.opts.wallet.walletName, {
      networkId: sdkNetworkId('localnet'),
    });
  }

  private async sampleWorth(): Promise<void> {
    try {
      const [balance, pool] = await Promise.all([this.api().balance(), this.api().poolState()]);
      const sample: NetWorthSample = {
        ts: Date.now(),
        worthA: netWorthA(balance, pool),
        totalA: balance.totalA.toString(),
        totalB: balance.totalB.toString(),
        totalLp: balance.totalLp.toString(),
        price: samplePrice(stateToSample(pool)),
      };
      const dir = join(this.opts.historyDir, 'agents');
      await mkdir(dir, { recursive: true });
      await appendFile(join(dir, `${this.id}.jsonl`), `${JSON.stringify(sample)}\n`, 'utf8');
    } catch {
      // sampling is best-effort; the run continues
    }
  }
}
