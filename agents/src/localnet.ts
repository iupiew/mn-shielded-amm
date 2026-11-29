/**
 * Localnet plumbing shared by the demo orchestrator and single sessions:
 * TCP probes, fresh pool deploy, faucet mint + seed. All commands shell out
 * to `mn` — this module owns the "prepare a tradeable localnet pool" story.
 * @module
 */

import { spawn } from 'node:child_process';

const PROOF_SERVER = process.env.AMM_PROOF_SERVER ?? 'http://127.0.0.1:6300';

export function log(msg: string): void {
  process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${msg}\n`);
}

export function run(
  cmd: string,
  args: readonly string[],
  timeoutMs = 300_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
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

export async function tcpOpen(host: string, port: number, timeoutMs = 3000): Promise<boolean> {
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
export async function requireLocalnet(): Promise<void> {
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
  // The docker proof-server doesn't serve /healthz (404) — the TCP probe above
  // already proved it's up; only surface real errors (5xx etc).
  if (proof && !proof.ok && proof.status !== 404) log(`warning: proof server healthz returned ${proof.status}`);
  log('localnet ok: node :9944 · indexer :8088 · proof-server :6300');
}

/**
 * Preprod preflight: the wallet serve (`:9933` by default) plus a reachable
 * proof server. Indexer/RPC live on Blockfrost — probed lazily by the first
 * connect rather than here (they're remote and rate-limited).
 */
export async function requirePreprod(): Promise<void> {
  const serveUrl = process.env.AMM_SERVE_URL ?? 'ws://127.0.0.1:9933';
  const servePort = Number(new URL(serveUrl).port || 80);
  if (!(await tcpOpen('127.0.0.1', servePort))) {
    throw new Error(`preprod wallet serve not reachable on :${servePort} — run the serve-loop (docs/runbook.md § preflight)`);
  }
  const proof = process.env.AMM_PROOF_SERVER ?? 'http://127.0.0.1:6300';
  const health = await fetch(`${proof}/healthz`).catch(() => null);
  if (health && !health.ok && health.status !== 404) {
    throw new Error(`proof server ${proof} unhealthy (${health.status})`);
  }
  log(`preprod ok: serve :${servePort} · proof ${proof}`);
}

/** Network-aware preflight dispatcher. */
export async function requireNetwork(network: 'localnet' | 'preprod' | 'mainnet'): Promise<void> {
  if (network === 'localnet') return requireLocalnet();
  if (network === 'preprod') return requirePreprod();
  throw new Error('mainnet is not wired yet — use localnet or preprod');
}

/** Deploy a fresh faucet-open pool via the CLI; returns the contract address. */
export async function deployPool(): Promise<string> {
  log('deploying fresh pool (faucet open, ~1-4 min)…');
  const owner = await run('node', ['scripts/owner-args.mjs', '--faucet-open']);
  if (!owner.ok) throw new Error(`owner-args failed: ${owner.stderr.slice(0, 300)}`);
  const deploy = await run(
    'mn',
    ['contract', 'deploy', '--managed', 'contract/managed/pool', '--wallet', 'devnet-main', '--args', owner.stdout.trim(), '--json'],
    420_000,
  );
  // mn reports contract-deploy failures on stdout (JSON) too — include both so
  // the error is never empty (a bare "contract deploy failed:" hid a zero-NIGHT
  // wallet during the 2026-10-23 fresh-chain demo).
  if (!deploy.ok) throw new Error(`contract deploy failed: ${[deploy.stderr, deploy.stdout].filter(Boolean).join(' ').slice(0, 300)}`);
  const parsed = JSON.parse(deploy.stdout) as { address?: string };
  if (!parsed.address) throw new Error(`deploy output missing address: ${deploy.stdout.slice(0, 200)}`);
  log(`pool deployed: ${parsed.address}`);
  return parsed.address;
}

/** Retry `fn` until it succeeds or `timeoutMs` elapses; log one line per wait. */
async function retryUntil<T>(what: string, timeoutMs: number, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (Date.now() > deadline) throw err;
      log(`waiting for ${what} (${err instanceof Error ? err.message.slice(0, 80) : err})…`);
      await new Promise((r) => setTimeout(r, 3_000));
    }
  }
}

/** Mint A+B via the faucet and seed the pool (fresh-demo precondition). */
export async function mintAndSeed(contract: string): Promise<void> {
  log('minting 1,000,000 A+B via faucet…');
  const { createNodeAmm } = await import('mn-amm-api/dist/api/src/amm/node.js');
  // On a fresh chain the indexer can answer HTTP seconds after deploy before
  // the contract state is a usable StateValue — connect, faucet and seed all
  // then die with "expected instance of StateValue". Retry each step until
  // the state settles (once readable, the indexer only moves forward).
  const node = await retryUntil('contract state (connect)', 90_000, () =>
    createNodeAmm({
      contractAddress: contract,
      wallet: 'devnet-main',
      networkId: process.env.AMM_NETWORK_ID ?? 'undeployed',
      managedDir: process.env.AMM_MANAGED_DIR ?? 'contract/managed/pool',
      // Distinct LevelDB store per in-process connection (one store is locked
      // per handle, and each wallet needs its own private state anyway).
      storeSuffix: '_mintseed',
      // faucet()/seed() use the returned coins directly — no coin-cache reads.
      syncWallet: false,
    }),
  );
  try {
    const [coinA, coinB] = await retryUntil('faucet', 90_000, () =>
      node.api.faucet({ amountA: 1_000_000n, amountB: 1_000_000n }),
    );
    log(`minted A ${coinA.value} · B ${coinB.value} — seeding pool`);
    const result = await retryUntil('seed', 90_000, () => node.api.seed(coinA, coinB));
    log(`pool seeded: initial LP ${result.initialLp} (tx ${result.txId.slice(0, 12)}…)`);
  } finally {
    node.close();
  }
}
