/**
 * mn-amm-agents — scripted strategy bots over the shared AMM api.
 *
 * `pnpm --filter mn-amm-agents run demo` runs the localnet demo: fresh pool deploy →
 * faucet mint + seed → three agents (market-maker, mean-reversion, random
 * baseline) trade for a fixed number of ticks → results table vs baseline.
 *
 * History flows through the shared JSONL feed (`history/`), so the web UI
 * Chart tab and the TUI chart pane show the run live.
 * @module
 */

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { PriceSampler, TradeJournal } from 'mn-amm-api/dist/api/src/amm/history.js';
import { agentWalletSpecs, ensureAgentWallet, startAgentServe, stopAgentServes, type AgentWallet } from './funding.js';
import { AgentRunner, ProveGate } from './runner.js';
import { marketMaker, meanReversion, randomBaseline } from './strategies.js';

const HISTORY_DIR = process.env.AMM_HISTORY_DIR ?? 'history';
const TICK_MS = Number(process.env.AGENT_TICK_MS ?? 20_000);
const TICKS = Number(process.env.AGENT_TICKS ?? 15);
const PROOF_SERVER = process.env.AMM_PROOF_SERVER ?? 'http://127.0.0.1:6300';

function log(msg: string): void {
  process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${msg}\n`);
}

function run(cmd: string, args: readonly string[], timeoutMs = 300_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, stdout, stderr });
    });
  });
}

async function tcpOpen(host: string, port: number, timeoutMs = 3000): Promise<boolean> {
  const { connect } = await import('node:net');
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      done(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      done(false);
    });
  });
}

/**
 * Probe the services directly (TCP + proof health) — `mn localnet status`
 * shells to docker and is flaky under load; ports don't lie.
 */
async function requireLocalnet(): Promise<void> {
  const checks: [string, string, number][] = [
    ['node', '127.0.0.1', 9944],
    ['indexer', '127.0.0.1', 8088],
    ['proof-server', '127.0.0.1', 6300],
  ];
  const down: string[] = [];
  for (const [name, host, port] of checks) {
    if (!(await tcpOpen(host, port))) down.push(`${name}:${port}`);
  }
  if (down.length > 0) throw new Error(`localnet not reachable: ${down.join(', ')} — run: mn localnet up`);
  const proof = await fetch(`${PROOF_SERVER}/healthz`).catch(() => null);
  if (proof && !proof.ok) log(`warning: proof server healthz returned ${proof.status}`);
  log('localnet ok: node :9944 · indexer :8088 · proof-server :6300');
}

/** Deploy a fresh faucet-open pool via the CLI; returns the contract address. */
async function deployPool(): Promise<string> {
  log('deploying fresh pool (faucet open, ~1-4 min)…');
  const owner = await run('node', ['scripts/owner-args.mjs', '--faucet-open']);
  if (!owner.ok) throw new Error(`owner-args failed: ${owner.stderr.slice(0, 300)}`);
  const deploy = await run('mn', ['contract', 'deploy', '--managed', 'contract/managed/pool', '--wallet', 'devnet-main', '--args', owner.stdout.trim(), '--json'], 420_000);
  if (!deploy.ok) throw new Error(`contract deploy failed: ${deploy.stderr.slice(0, 300)}`);
  const parsed = JSON.parse(deploy.stdout) as { address?: string };
  if (!parsed.address) throw new Error(`deploy output missing address: ${deploy.stdout.slice(0, 200)}`);
  log(`pool deployed: ${parsed.address}`);
  return parsed.address;
}

/** Mint A+B via the faucet and seed the pool (fresh-demo precondition). */
async function mintAndSeed(contract: string): Promise<void> {
  log('minting 1,000,000 A+B via faucet…');
  const { createNodeAmm } = await import('mn-amm-api/dist/api/src/amm/node.js');
  const node = await createNodeAmm({
    contractAddress: contract,
    wallet: 'devnet-main',
    networkId: process.env.AMM_NETWORK_ID ?? 'undeployed',
    managedDir: process.env.AMM_MANAGED_DIR ?? 'contract/managed/pool',
    // Distinct LevelDB store per in-process connection (one store is locked
    // per handle, and each wallet needs its own private state anyway).
    storeSuffix: '_mintseed',
    // faucet()/seed() use the returned coins directly — no coin-cache reads.
    syncWallet: false,
  });
  try {
    const [coinA, coinB] = await node.api.faucet({ amountA: 1_000_000n, amountB: 1_000_000n });
    log(`minted A ${coinA.value} · B ${coinB.value} — seeding pool`);
    const result = await node.api.seed(coinA, coinB);
    log(`pool seeded: initial LP ${result.initialLp} (tx ${result.txId.slice(0, 12)}…)`);
  } finally {
    node.close();
  }
}

async function demo(): Promise<void> {
  await requireLocalnet();
  const contract = process.env.AMM_CONTRACT ?? (await deployPool());
  if (!process.env.AMM_CONTRACT) await mintAndSeed(contract);

  const ids = ['mm', 'mr', 'rnd'];
  const specs = agentWalletSpecs(ids);
  const wallets: AgentWallet[] = [];
  for (const spec of specs) {
    await ensureAgentWallet(spec, log);
    wallets.push(await startAgentServe(spec, 'logs/agents', log));
  }

  await mkdir(HISTORY_DIR, { recursive: true });
  const journal = new TradeJournal({ dir: HISTORY_DIR });
  // Shared sampler: one heartbeat feed for all agents + the chart panes.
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
  const sampler = new PriceSampler(samplerAmm.api, { dir: HISTORY_DIR, pollMs: 10_000 });
  sampler.start();
  const priceFeed = {
    recent(): readonly number[] {
      return sampler
        .list()
        .slice(-60)
        .map((s) => Number(s.reserveB) / Number(s.reserveA))
        .filter((p) => Number.isFinite(p) && p > 0);
    },
  };

  const strategies = [marketMaker(), meanReversion(), randomBaseline()];
  // One shared gate: proves serialize across agents. Without it, reacting
  // strategies fire simultaneously after a price move and the concurrent
  // prove payloads OOM the local proof server on memory-constrained hosts.
  const proveGate = new ProveGate();
  const runners = wallets.map(
    (wallet, i) =>
      new AgentRunner({
        wallet,
        contract,
        strategy: strategies[i]!,
        journal,
        historyDir: HISTORY_DIR,
        priceFeed,
        proveGate,
        tickMs: TICK_MS,
        seed: 1000 + i * 97,
        log,
      }),
  );

  log(`connecting ${runners.length} agents…`);
  for (const runner of runners) await runner.connect();

  // The tick stagger only offsets loop starts; the prove gate is what keeps
  // actions from stacking once prove latency (1-2 min) desynchronizes ticks.
  runners.forEach((runner, i) => setTimeout(() => runner.start(), (i * TICK_MS) / 3));

  log(`running ${TICKS} ticks × ${TICK_MS / 1000}s per agent (≈${Math.ceil((TICKS * TICK_MS) / 60_000)} min)…`);
  await new Promise((r) => setTimeout(r, TICKS * TICK_MS + TICK_MS));
  await Promise.all(runners.map((r) => r.stop()));

  const reports = await Promise.all(runners.map((r) => r.report()));
  const baseline = reports.find((r) => r.strategy === 'random');
  const rows = reports.map((r) => ({
    ...r,
    pnlPct: r.startWorthA > 0 ? ((r.endWorthA - r.startWorthA) / r.startWorthA) * 100 : 0,
    vsBaseline: baseline && baseline.endWorthA > 0 ? ((r.endWorthA - baseline.endWorthA) / baseline.endWorthA) * 100 : null,
  }));
  const summary = {
    ts: new Date().toISOString(),
    contract,
    ticks: TICKS,
    tickMs: TICK_MS,
    agents: rows,
  };
  await mkdir(joinPath(HISTORY_DIR, 'agents'), { recursive: true });
  await writeFile(joinPath(HISTORY_DIR, 'agents', 'results.json'), `${JSON.stringify(summary, null, 2)}\n`);

  log('── results ─────────────────────────────────────────────');
  log('agent  strategy        start(A)    end(A)     PnL%     vs random');
  for (const r of rows) {
    log(
      `${r.id.padEnd(6)} ${r.strategy.padEnd(14)} ${r.startWorthA.toFixed(0).padStart(10)} ${r.endWorthA.toFixed(0).padStart(10)} ${r.pnlPct.toFixed(2).padStart(8)} ${r.vsBaseline === null ? '     —' : `${r.vsBaseline.toFixed(2).padStart(8)}%`}`,
    );
  }
  log(`actions: ${rows.map((r) => `${r.id}=${r.swaps}sw/${r.faucets}fa/${r.errors}err`).join(' ')}`);
  log(`history: ${HISTORY_DIR}/ (pool · trades · agents/*.jsonl · agents/results.json)`);

  sampler.stop();
  await sampler.flush();
  await journal.flush();
  samplerAmm.close();
  await stopAgentServes();
}

function joinPath(...parts: string[]): string {
  return parts.join('/');
}

const command = process.argv[2];
if (command === 'demo') {
  demo().catch((error) => {
    log(`demo failed: ${error instanceof Error ? error.message : String(error)}`);
    void stopAgentServes().finally(() => process.exit(1));
  });
} else {
  process.stderr.write('usage: mn-amm-agents demo\n');
  process.exit(1);
}
