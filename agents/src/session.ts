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

import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PriceSampler, TradeJournal } from 'mn-amm-api/dist/api/src/amm/history.js';
import { resolveNetwork, sdkNetworkId, type AgentNetwork } from 'mn-amm-api/dist/api/src/amm/network.js';
import { deployPool, log as defaultLog, mintAndSeed, requireNetwork } from './localnet.js';
import {
  agentWalletSpecs,
  ensureAgentWallet,
  ensurePreprodWallet,
  startAgentServe,
  stopAgentServes,
  preprodWalletSpec,
  type AgentWallet,
} from './funding.js';
import { LiveSessions } from './live.js';
import { AgentRunner, ProveGate, type AgentReport, type AgentStatus } from './runner.js';
import { strategyMeta, type Strategy } from './strategies.js';

export interface SessionHostOptions {
  /** Reuse an already-deployed pool instead of deploying a fresh one. */
  readonly contract?: string;
  readonly historyDir?: string;
  readonly samplerPollMs?: number;
  /** localnet | preprod | mainnet. Default: AMM_NETWORK / AMM_NETWORK_ID / localnet. */
  readonly network?: AgentNetwork;
}

/**
 * Shared wiring for one pool: contract resolution, sampler (pool.jsonl),
 * journal (trades.jsonl), live.json registry and the cross-agent prove gate.
 */
export class SessionHost {
  readonly contract: string;
  readonly historyDir: string;
  readonly network: AgentNetwork;
  readonly journal: TradeJournal;
  readonly sampler: PriceSampler;
  readonly proveGate: ProveGate;
  readonly live: LiveSessions;
  readonly priceFeed: { recent(): readonly number[] };
  private readonly samplerAmm: { close(): void };

  private constructor(
    contract: string,
    historyDir: string,
    network: AgentNetwork,
    journal: TradeJournal,
    sampler: PriceSampler,
    samplerAmm: { close(): void },
    live: LiveSessions,
  ) {
    this.contract = contract;
    this.historyDir = historyDir;
    this.network = network;
    this.journal = journal;
    this.sampler = sampler;
    this.samplerAmm = samplerAmm;
    this.live = live;
    // Preprod proves go through one proof server shared by every agent
    // process on the host — add the cross-process lock on top of the
    // in-process queue (one preprod prove peaks ~1.6 GB; stacking OOMs).
    this.proveGate = new ProveGate(network === 'preprod' ? '/tmp/mn-amm-prove.lock' : undefined);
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

  /**
   * Network-aware host setup:
   *  - localnet: probe docker services, deploy+seed a pool when none was given.
   *  - preprod: require an explicit contract (the deployed pool), connect the
   *    sampler over Blockfrost + the shared agent wallet.
   */
  static async create(opts: SessionHostOptions = {}, log: (msg: string) => void = defaultLog): Promise<SessionHost> {
    const network = opts.network ?? resolveNetwork();
    await requireNetwork(network);

    let contract = opts.contract ?? process.env.AMM_CONTRACT;
    if (!contract) {
      if (network !== 'localnet') {
        throw new Error(`--contract (or AMM_CONTRACT) required on ${network} — preprod pool: npx mn-amm pools list`);
      }
      contract = await deployPool();
      await mintAndSeed(contract);
    }

    // Per-network default history dir so a localnet run never clobbers the
    // accumulating preprod chart data (and vice versa). AMM_HISTORY_DIR wins.
    const historyDir =
      opts.historyDir ?? process.env.AMM_HISTORY_DIR ?? (network === 'localnet' ? 'history' : `history/${network}`);
    await mkdir(historyDir, { recursive: true });

    const journal = new TradeJournal({ dir: historyDir });
    const samplerAmm =
      network === 'preprod'
        ? await createPreprodSamplerAmm(contract)
        : await createLocalnetSamplerAmm(contract);
    const sampler = new PriceSampler(samplerAmm.api, { dir: historyDir, pollMs: opts.samplerPollMs ?? 10_000 });
    sampler.start();
    return new SessionHost(contract, historyDir, network, journal, sampler, samplerAmm, new LiveSessions(historyDir));
  }

  /**
   * Ensure the agent wallet is usable. Localnet: per-agent wallets with
   * airdrop + dust + a dedicated serve. Preprod: the ONE shared wallet (names
   * live in our journal), served by the already-running serve-loop.
   */
  async prepareAgent(id: string, log: (msg: string) => void = defaultLog): Promise<AgentWallet> {
    if (this.network === 'preprod') {
      const spec = await ensurePreprodWallet(log);
      return { id, walletName: spec.walletName, servePort: spec.servePort, airdropNight: 0, serveUrl: spec.serveUrl };
    }
    const [walletSpec] = agentWalletSpecs([id]);
    await ensureAgentWallet(walletSpec!, log);
    return startAgentServe(walletSpec!, join(dirname(this.historyDir), 'logs', 'agents'), log);
  }

  createRunner(args: {
    wallet: AgentWallet;
    strategy: Strategy;
    tickMs: number;
    seed: number;
    topup?: boolean;
    /** Display name for journal/markers (defaults to the id). */
    name?: string;
    log: (msg: string) => void;
  }): AgentRunner {
    return new AgentRunner({
      wallet: args.wallet,
      contract: this.contract,
      network: this.network,
      strategy: args.strategy,
      journal: this.journal,
      historyDir: this.historyDir,
      priceFeed: this.priceFeed,
      proveGate: this.proveGate,
      tickMs: args.tickMs,
      seed: args.seed,
      name: args.name,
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

/** Preprod sampler: read-only connection (no coins) over Blockfrost. */
async function createPreprodSamplerAmm(contract: string): Promise<{ api: Awaited<ReturnType<typeof import('mn-amm-api/dist/api/src/amm/preprod.js').createPreprodAmm>>['api']; close(): void }> {
  const { createPreprodAmm } = await import('mn-amm-api/dist/api/src/amm/preprod.js');
  const preprod = await createPreprodAmm({
    contractAddress: contract,
    wallet: preprodWalletSpec().walletName,
    storeSuffix: '_sampler',
  });
  return { api: preprod.api, close: () => preprod.close() };
}

/** Localnet sampler: the proven createNodeAmm path. */
async function createLocalnetSamplerAmm(contract: string): Promise<{ api: Awaited<ReturnType<typeof import('mn-amm-api/dist/api/src/amm/node.js').createNodeAmm>>['api']; close(): void }> {
  const { createNodeAmm } = await import('mn-amm-api/dist/api/src/amm/node.js');
  const node = await createNodeAmm({
    contractAddress: contract,
    wallet: 'devnet-main',
    networkId: sdkNetworkId('localnet'),
    managedDir: process.env.AMM_MANAGED_DIR ?? 'contract/managed/pool',
    storeSuffix: '_sampler',
    // Sampler only reads pool state (indexer push / HTTP query) — no coins.
    syncWallet: false,
  });
  return { api: node.api, close: () => node.close() };
}

export interface RunSessionOptions {
  /** Strategy id or agent slug from the registry (e.g. "market-maker", "mm"). */
  readonly strategyId: string;
  /** Override the registry's agent slug (history/live file id + wallet name). */
  readonly agentId?: string;
  /** Display name for charts/dashboard (defaults to the agent id). */
  readonly agentName?: string;
  /** localnet | preprod | mainnet. Default: AMM_NETWORK / AMM_NETWORK_ID / localnet. */
  readonly network?: AgentNetwork;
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
  readonly network: AgentNetwork;
  /** History directory the session journaled into (writeResults target). */
  readonly historyDir: string;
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
  const agentName = opts.agentName ?? agentId;
  const capitalA = opts.capitalA ?? meta.defaultCapitalA;
  const capitalB = opts.capitalB ?? meta.defaultCapitalB;
  const ticks = opts.ticks ?? 15;
  const tickMs = opts.tickMs ?? 20_000;
  if (capitalA <= 0n || capitalB <= 0n) throw new Error('capital must be positive');
  if (ticks < 1) throw new Error('ticks must be >= 1');
  if (tickMs < 1_000) throw new Error('tick-ms must be >= 1000');

  const host = await SessionHost.create(
    { contract: opts.contract, historyDir: opts.historyDir, network: opts.network },
    log,
  );
  // Full address so orchestrators (scripts/demo-agents.mjs) can point the CLI
  // watcher at the same pool the agent trades against.
  log(`session contract: ${host.contract}`);
  const runMeta: RunMeta = {
    startedTs: new Date().toISOString(),
    status: 'running',
    network: host.network,
    contract: host.contract,
    ticks,
    tickMs,
    agents: [{ id: agentId, name: agentName, strategy: meta.id }],
  };
  await writeRunMeta(host.historyDir, runMeta);
  let runner: AgentRunner | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let completed = false;
  try {
    const wallet = await host.prepareAgent(agentId, log);
    runner = host.createRunner({
      wallet,
      strategy: meta.create(),
      tickMs,
      seed: opts.seed ?? 1000,
      topup: opts.topup ?? false,
      name: agentName,
      log,
    });
    await runner.connect();
    await host.live.upsert({
      id: agentId,
      name: agentName,
      strategy: meta.id,
      label: meta.label,
      contract: host.contract,
      startedTs: new Date().toISOString(),
      status: 'running',
    });
    // Allocation: mint the budget to the agent's wallet before the first tick.
    await runner.allocate(capitalA, capitalB);
    log(`[${agentName}] session: ${meta.label} · budget ${capitalA}A+${capitalB}B · ${ticks} ticks × ${tickMs / 1000}s`);
    runner.start();
    heartbeat = setInterval(() => {
      void host.live.heartbeat(agentId, pickCounters(runner!.status()));
    }, Math.max(2_000, Math.floor(tickMs / 2)));

    await new Promise((r) => setTimeout(r, ticks * tickMs + tickMs));
    await runner.stop();
    const report = await runner.report();
    const pnlPct = report.startWorthA > 0 ? ((report.endWorthA - report.startWorthA) / report.startWorthA) * 100 : 0;
    completed = true;
    return { report, pnlPct, contract: host.contract, network: host.network, historyDir: host.historyDir };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    if (runner) await host.live.markStopped(runner.status().id);
    await writeRunMeta(host.historyDir, {
      ...runMeta,
      status: completed ? 'done' : 'failed',
      endedTs: new Date().toISOString(),
    }).catch((error) => log(`run-meta update failed: ${String(error).slice(0, 120)}`));
    await host.close();
  }
}

/** One agent's final row in the results summary (PnL + optional baseline delta). */
export interface ResultRow extends AgentReport {
  readonly pnlPct: number;
  readonly vsBaseline: number | null;
}

/** Start/end marker for one run; written at start so crashes leave a trace. */
export interface RunMeta {
  readonly startedTs: string;
  readonly endedTs?: string;
  readonly status: 'running' | 'done' | 'failed';
  readonly network: AgentNetwork;
  readonly contract: string;
  readonly ticks: number;
  readonly tickMs: number;
  readonly agents: ReadonlyArray<{ readonly id: string; readonly name: string; readonly strategy: string }>;
}

/** Write `historyDir/run-meta.json` (latest run; updated on start and end). */
export async function writeRunMeta(historyDir: string, meta: RunMeta): Promise<string> {
  await mkdir(historyDir, { recursive: true });
  const path = join(historyDir, 'run-meta.json');
  await writeFile(path, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  return path;
}

/** Persist the end-of-run summary the UI results table reads. */
export async function writeResults(
  historyDir: string,
  summary: { ts: string; network: AgentNetwork; contract: string; ticks: number; tickMs: number; agents: ResultRow[] },
): Promise<string> {
  const dir = join(historyDir, 'agents');
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'results.json');
  await writeFile(path, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  // results.json holds only the latest run — append the same summary as one
  // JSONL line so preprod runs accumulate a durable snapshot history.
  await appendFile(join(dir, 'results.jsonl'), `${JSON.stringify(summary)}\n`, 'utf8');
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
