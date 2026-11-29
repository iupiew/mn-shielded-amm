#!/usr/bin/env node
/**
 * Preprod live demo: one named strategy agent trading the deployed preprod
 * pool, with the optional watch-only UI attached — the MN usability test for
 * the whole shielded-AMM stack.
 *
 * Flow:
 *   1. preflight preprod infra: serve :9933 (ws round-trip), proof :6300,
 *      bf-proxy :8546 (presence only), agents build
 *   2. spawn `agents … session --network preprod --strategy <id> --id …
 *      --name …` in the background — the agent syncs the shared agent
 *      wallet, journals into $AMM_HISTORY_DIR (history/preprod by default)
 *      and trades the live pool every tick
 *   3. poll `pool-state` through the CLI so the demo proves CLI↔UI feed
 *      parity; Ctrl+C stops the agent and prints the session results
 *   4. with --with-ui, launch the vite dev server on :3000 (watch-only data
 *      comes from the same history dir)
 *
 * Usage:
 *   node scripts/preprod-demo.mjs [--strategy mm] [--id alice] [--name Alice]
 *        [--ticks 6] [--tick-ms 20000] [--topup] [--fresh] [--with-ui]
 *        [--contract <hex>]
 * Env:  AMM_HISTORY_DIR (default history/preprod), AMM_WALLET (default
 *       mn-amm-agent), AMM_SERVE_URL, AMM_PROOF_SERVER, AMM_NETWORK.
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { createConnection } from 'node:net';
import { isAbsolute, join } from 'node:path';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

const argv = process.argv.slice(2);
const withUi = argv.includes('--with-ui');
const fresh = argv.includes('--fresh');
const topup = argv.includes('--topup');

function argValue(name) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
}

function requireInt(name, fallback, { min = 1 } = {}) {
  const raw = argValue(name);
  if (raw === undefined) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < min) {
    console.error(`${name} must be an integer >= ${min}, got: ${raw}`);
    process.exit(2);
  }
  return n;
}

const strategy = argValue('--strategy') ?? 'mm';
const id = argValue('--id') ?? 'alice';
const name = argValue('--name') ?? id;
const ticks = requireInt('--ticks', 6);
const tickMs = requireInt('--tick-ms', 20_000, { min: 1_000 });
const contract = argValue('--contract') ?? process.env.AMM_CONTRACT;

const historyDir = (() => {
  const configured = process.env.AMM_HISTORY_DIR ?? 'history/preprod';
  return isAbsolute(configured) ? configured : join(REPO, configured);
})();

const serveUrl = process.env.AMM_SERVE_URL ?? 'ws://127.0.0.1:9933';
const servePort = Number(serveUrl.split(':').pop() ?? 9933);
const log = (msg) => console.error(`${new Date().toISOString().slice(11, 19)} ${msg}`);

function tcpOpen(host, port, timeoutMs = 1_500) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One DApp-Connector round-trip: is the serve answering wallet requests? */
function serveRoundTrip(url, timeoutMs = 5_000) {
  return new Promise((resolve) => {
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      resolve(false);
      return;
    }
    const done = (ok) => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getShieldedAddresses', params: {} })));
    ws.addEventListener('message', () => {
      clearTimeout(timer);
      done(true);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      done(false);
    });
  });
}

function sh(args, opts = {}) {
  return new Promise((resolve) => {
    const { timeout, ...rest } = opts;
    const child = spawn('node', ['cli/src/cli.ts', ...args], { cwd: REPO, ...rest });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = timeout
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, timeout)
      : null;
    child.stdout?.on('data', (c) => (stdout += c));
    child.stderr?.on('data', (c) => (stderr += c));
    const settle = (extra) => {
      if (timer) clearTimeout(timer);
      resolve({ ok: false, stdout, stderr, timedOut, timeout, ...extra });
    };
    child.on('error', (err) => settle({ stderr: `${stderr}${err.message}` }));
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ ok: code === 0, code, signal, stdout, stderr, timedOut, timeout });
    });
  });
}

/** Rotate the journal dir (only with --fresh): history/prod → history/archive-<ts>. */
function rotateHistory() {
  if (!existsSync(historyDir)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  renameSync(historyDir, join(historyDir, '..', `archive-${stamp}`));
  log(`rotated ${historyDir} → archive-${stamp}`);
}

async function preflight() {
  const required = [
    [`serve (${serveUrl})`, '127.0.0.1', servePort],
    ['proof-server', '127.0.0.1', 6300],
  ];
  const down = [];
  for (const [label, host, port] of required) {
    if (!(await tcpOpen(host, port))) down.push(`${label} :${port}`);
  }
  const bfProxy = await tcpOpen('127.0.0.1', 8546);
  if (down.length > 0) {
    log(`preprod infra down (${down.join(', ')})`);
    log('restart: `systemctl --user start preprod-serve.service` (or the serve-loop) + proof server :6300');
    process.exit(1);
  }
  if (!bfProxy) log('warn: bf-proxy :8546 not detected — sponsored balance reads may fail');
  // The serve port opening isn't enough: wait for a ws round-trip (wallet synced).
  if (!(await serveRoundTrip(serveUrl))) {
    log(`serve ws did not answer at ${serveUrl} (mid-sync?) — retry in a minute`);
    process.exit(1);
  }
  const agentsDist = join(REPO, 'agents', 'dist', 'index.js');
  if (!existsSync(agentsDist)) {
    log(`agents build missing (${agentsDist}) — run: pnpm --filter mn-amm-agents run build`);
    process.exit(1);
  }
  if (!process.env.AMM_PROOF_SERVER) log('warn: AMM_PROOF_SERVER unset — agent proves go to the wallet-config server');
}

/** Print the current pool state + recent results from the journal tree. */
function sampleState() {
  return sh(['pool-state', '--json'], { timeout: 240_000 });
}

function printResults() {
  const resultsPath = join(historyDir, 'agents', 'results.jsonl');
  if (!existsSync(resultsPath)) {
    log('no session results recorded (run-meta + results land here after each session)');
    return;
  }
  try {
    const text = readFileSync(resultsPath, 'utf8').trim().split('\n').filter(Boolean);
    const last = text.at(-1);
    if (!last) return;
    const parsed = JSON.parse(last);
    log(`results: ${parsed.agents?.length ?? 0} agent row(s) · network ${parsed.network ?? '?'} · ticks ${parsed.ticks ?? '?'} · ts ${new Date(parsed.ts ?? Date.now()).toISOString()}`);
  } catch (error) {
    log(`could not parse results: ${error}`);
  }
}

async function main() {
  mkdirSync(join(REPO, 'logs'), { recursive: true });
  if (fresh) rotateHistory();
  mkdirSync(historyDir, { recursive: true });
  await preflight();

  const sessionArgs = [
    'agents/dist/index.js',
    'session',
    '--network', 'preprod',
    '--strategy', strategy,
    '--id', id,
    '--name', name,
    '--capital', String(500_000),
    '--tick-ms', String(tickMs),
    ...(contract ? ['--contract', contract] : []),
    ...(topup ? ['--topup'] : []),
    // Ticks come from the CLI env (flags.ticks defaults to Infinity in session):
    ...(Number.isFinite(ticks) ? ['--ticks', String(ticks)] : []),
  ];
  const env = {
    ...process.env,
    AMM_NETWORK: 'preprod',
    AMM_SERVE_URL: serveUrl,
    AMM_HISTORY_DIR: historyDir,
  };
  log(`spawning session: ${sessionArgs.join(' ')}`);

  const logFd = openSync(join(REPO, 'logs', 'preprod-demo.log'), 'a');
  const child = spawn('node', sessionArgs, { cwd: REPO, env, stdio: ['ignore', 'inherit', logFd] });
  if (withUi) {
    const ui = spawn('pnpm', ['--filter', 'mn-amm-ui', 'run', 'dev'], { cwd: REPO, env, stdio: 'inherit', detached: false });
    child.on('close', () => ui.kill('SIGTERM'));
  }

  // Poll the pool through the CLI while the session ticks; Ctrl+C stops it.
  process.on('SIGINT', () => {
    log('stopping session (SIGINT)…');
    child.kill('SIGINT');
  });
  child.on('close', (code) => {
    if (code === null || code === 0) log(`session finished (exit ${code ?? 'signal'})`);
    else log(`session FAILED (exit ${code}) — see stderr above / logs/preprod-demo.log`);
    printResults();
    process.exit(code === 0 ? 0 : code ?? 1);
  });

  const stopped = new Promise((resolve) => child.once('close', () => resolve()));
  while (child.exitCode === null) {
    // Poll, but wake immediately once the session closes (Ctrl+C must not hang on a sample).
    const result = await Promise.race([sampleState().then((r) => r), stopped.then(() => null)]);
    if (child.exitCode !== null) break;
    if (result?.ok) {
      try {
        const s = JSON.parse(result.stdout);
        log(`pool reserves ${s.reserveA}/${s.reserveB} · lp ${s.lpSupply} · paused ${s.paused}`);
      } catch {
        log('pool-state: malformed output (see log)');
      }
    } else if (result) {
      log(`pool-state failed (${result.timedOut ? 'timeout' : `exit ${result.code ?? '?'}`})`);
    }
    await Promise.race([sleep(15_000), stopped]);
  }
}

main().catch((error) => {
  log(`fatal: ${error?.message ?? error}`);
  process.exit(1);
});
