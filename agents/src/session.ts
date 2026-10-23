/**
 * Agent session core: a host that prepares a tradeable localnet pool (deploy
 * + seed, or reuse `AMM_CONTRACT`/`--contract`), owns the shared history
 * wiring (PriceSampler + TradeJournal + live.json), and runs one or more
 * AgentRunners against it.
 *
 * `runSession()` is the plug'n'play entry point behind `mn-amm agent run`:
 * pick a strategy from the registry, allocate capital once, tick until done.
 * The 3-agent demo orchestrator (index.ts) composes the same host with
 * simultaneous runners + the shared ProveGate.
 * @module
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PriceSampler, TradeJournal } from 'mn-amm-api/dist/api/src/amm/history.js';
import { deployPool, log as defaultLog, mintAndSeed, requireLocalnet } from './localnet.js';
import { agentWalletSpecs, ensureAgentWallet, startAgentServe, stopAgentServes, type AgentWallet } from './funding.js';
import { LiveSessions } from './live.js';
import { AgentRunner, ProveGate, type AgentReport, type AgentStatus } from './runner.js';
import { strategyMeta, type Strategy } from './strategies.js';

export interface SessionHostOptions {
  /** Reuse an already-deployed pool instead of deploying a fresh one. */
  readonly contract?: string;
  readonly historyDir?: string;
  readonly samplerPollMs?: number;
}

/**
 * Shared wiring for one pool: contract resolution, sampler (pool.jsonl),
 * journal (trades.jsonl), live.json registry and the cross-agent prove gate.
 */
export class SessionHost {
  readonly contract: string;
  readonly historyDir: string;
  readonly journal: TradeJournal;
  readonly sampler: PriceSampler;
  readonly proveGate = new ProveGate();
  readonly live: LiveSessions;
  readonly priceFeed: { recent(): readonly number[] };
  private readonly samplerAmm: { close(): void };

  private constructor(
    contract: string,
    historyDir: string,
    journal: TradeJournal,
    sampler: PriceSampler,
    samplerAmm: { close(): void },
    live: LiveSessions,
  ) {
    this.contract = contract;
    this.historyDir = historyDir;
    this.journal = journal;
    this.sampler = sampler;
    this.samplerAmm = samplerAmm;
    this.live = live;
    this.priceFeed = {
      recent(): readonly number[] {
        return sampler
          .list()
          .slice(-60)
          .map((s) => Number(s.reserveB) / Number(s.reserveA))
          .filter((p) => Number.isFinite(p) && p > 0);
      },
    };
  }

  /** Probe localnet, deploy+seed a pool when none was given, start the sampler. */
  static async create(opts: SessionHostOptions = {}, log: (msg: string) => void = defaultLog): Promise<SessionHost> {
    await requireLocalnet();
    const contract = opts.contract ?? process.env.AMM_CONTRACT ?? (await deployPool());
    if (!opts.contract && !process.env.AMM_CONTRACT) await mintAndSeed(contract);
    const historyDir = opts.historyDir ?? process.env.AMM_HISTORY_DIR ?? 'history';
    await mkdir(historyDir, { recursive: true });

    const journal = new TradeJournal({ dir: historyDir });
    const { createNodeAmm } = await import('mn-amm-api/dist/api/src/amm/node.js');
    const samplerAmm = await createNodeAmm({
      contractAddress: contract,
      wallet: 'devnet-main',
      networkId: process.env.AMM_NETWORK_ID ?? 'undeployed',
      managedDir: process.env.AMM_MANAGED_DIR ?? 'contract/managed/pool',
      storeSuffix: '_sampler',
      // Sampler only reads pool state (indexer push / HTTP query) — no coins.
      syncWallet: false,
    });
    const sampler = new PriceSampler(samplerAmm.api, { dir: historyDir, pollMs: opts.samplerPollMs ?? 10_000 });
    sampler.start();
    return new SessionHost(contract, historyDir, journal, sampler, samplerAmm, new LiveSessions(historyDir));
  }

  /** Ensure the agent wallet exists and its `mn serve` is up. */
  async prepareAgent(id: string, log: (msg: string) => void = defaultLog): Promise<AgentWallet> {
    const [spec] = agentWalletSpecs([id]);
    await ensureAgentWallet(spec!, log);
    return startAgentServe(spec!, join(dirname(this.historyDir), 'logs', 'agents'), log);
  }

  createRunner(args: {
    wallet: AgentWallet;
    strategy: Strategy;
    tickMs: number;
    seed: number;
    topup?: boolean;
    log: (msg: string) => void;
  }): AgentRunner {
    return new AgentRunner({
      wallet: args.wallet,
      contract: this.contract,
      strategy: args.strategy,
      journal: this.journal,
      historyDir: this.historyDir,
      priceFeed: this.priceFeed,
      proveGate: this.proveGate,
      tickMs: args.tickMs,
      seed: args.seed,
      log: args.log,
      topup: args.topup,
    });
  }

  /** Flush history, stop the sampler and all agent serves. */
  async close(): Promise<void> {
    this.sampler.stop();
    await this.sampler.flush();
    await this.journal.flush();
    this.samplerAmm.close();
    await stopAgentServes();
  }
}

export interface RunSessionOptions {
  /** Strategy id or agent slug from the registry (e.g. "market-maker", "mm"). */
  readonly strategyId: string;
  /** Override the registry's agent slug (history/live file id + wallet name). */
  readonly agentId?: string;
  /** Allocation minted once at start; defaults to the registry's suggestion. */
  readonly capitalA?: bigint;
  readonly capitalB?: bigint;
  readonly ticks?: number;
  readonly tickMs?: number;
  /** Reuse an already-deployed pool. */
  readonly contract?: string;
  readonly historyDir?: string;
  /** Opt back into the demo's self-faucet top-up (default off: trade the allocation). */
  readonly topup?: boolean;
  readonly seed?: number;
  readonly log?: (msg: string) => void;
}

export interface SessionResult {
  readonly report: AgentReport;
  readonly pnlPct: number;
  readonly contract: string;
}

/**
 * Standalone plug'n'play session: one strategy, one allocation, N ticks.
 * Deploys + seeds a pool unless one was provided; cleans up serves on exit.
 */
export async function runSession(opts: RunSessionOptions): Promise<SessionResult> {
  const log = opts.log ?? defaultLog;
  const meta = strategyMeta(opts.strategyId);
  if (!meta) throw new Error(`unknown strategy "${opts.strategyId}" — see: mn-amm agent strategies`);
  const agentId = opts.agentId ?? meta.agentId;
  const capitalA = opts.capitalA ?? meta.defaultCapitalA;
  const capitalB = opts.capitalB ?? meta.defaultCapitalB;
  const ticks = opts.ticks ?? 15;
  const tickMs = opts.tickMs ?? 20_000;
  if (capitalA <= 0n || capitalB <= 0n) throw new Error('capital must be positive');
  if (ticks < 1) throw new Error('ticks must be >= 1');
  if (tickMs < 1_000) throw new Error('tick-ms must be >= 1000');

  const host = await SessionHost.create(
    { contract: opts.contract, historyDir: opts.historyDir },
    log,
  );
  // Full address so orchestrators (scripts/demo-agents.mjs) can point the CLI
  // watcher at the same pool the agent trades against.
  log(`session contract: ${host.contract}`);
  let runner: AgentRunner | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  try {
    const wallet = await host.prepareAgent(agentId, log);
    runner = host.createRunner({
      wallet,
      strategy: meta.create(),
      tickMs,
      seed: opts.seed ?? 1000,
      topup: opts.topup ?? false,
      log,
    });
    await runner.connect();
    await host.live.upsert({
      id: agentId,
      strategy: meta.id,
      label: meta.label,
      contract: host.contract,
      startedTs: new Date().toISOString(),
      status: 'running',
    });
    // Allocation: mint the budget to the agent's wallet before the first tick.
    await runner.allocate(capitalA, capitalB);
    log(`[${agentId}] session: ${meta.label} · budget ${capitalA}A+${capitalB}B · ${ticks} ticks × ${tickMs / 1000}s`);
    runner.start();
    heartbeat = setInterval(() => {
      void host.live.heartbeat(agentId, pickCounters(runner!.status()));
    }, Math.max(2_000, Math.floor(tickMs / 2)));

    await new Promise((r) => setTimeout(r, ticks * tickMs + tickMs));
    await runner.stop();
    const report = await runner.report();
    const pnlPct = report.startWorthA > 0 ? ((report.endWorthA - report.startWorthA) / report.startWorthA) * 100 : 0;
    return { report, pnlPct, contract: host.contract };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    if (runner) await host.live.markStopped(runner.status().id);
    await host.close();
  }
}

/** One agent's final row in the results summary (PnL + optional baseline delta). */
export interface ResultRow extends AgentReport {
  readonly pnlPct: number;
  readonly vsBaseline: number | null;
}

/** Persist the end-of-run summary the UI results table reads. */
export async function writeResults(
  historyDir: string,
  summary: { ts: string; contract: string; ticks: number; tickMs: number; agents: ResultRow[] },
): Promise<string> {
  const dir = join(historyDir, 'agents');
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'results.json');
  await writeFile(path, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  return path;
}

export function pickCounters(status: AgentStatus): {
  ticks: number;
  swaps: number;
  faucets: number;
  errors: number;
  lastDecision: AgentStatus['lastDecision'];
} {
  return {
    ticks: status.ticks,
    swaps: status.swaps,
    faucets: status.faucets,
    errors: status.errors,
    lastDecision: status.lastDecision,
  };
}
