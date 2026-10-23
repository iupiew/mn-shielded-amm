#!/usr/bin/env node
/**
 * Agentic-trading demo: one strategy agent + a CLI watcher on the same
 * shielded pool, so the UI's Chart and Agents tabs watch both in real time.
 *
 * Flow (mirrors the trader story: pick strategy → allocate → watch):
 *   1. preflight localnet (node :9944 · indexer :8088 · proof-server :6300) + builds
 *   2. rotate `history/` → `history/archive-<ts>/` (fresh demo, no stale lines)
 *   3. spawn `agents/… session --strategy <id> --capital N` (background) — it
 *      deploys + seeds its own pool unless AMM_CONTRACT/--contract is given,
 *      then faucets the capital and trades each tick
 *   4. parse the printed `session contract: <hex>` and poll the same pool via
 *      the CLI (`mn-amm pool-state`) so the demo proves CLI↔UI time sync
 *   5. on exit, print the results table and the CLI-vs-UI price comparison
 *
 * Usage: node scripts/demo-agents.mjs [--with-ui] [--strategy market-maker]
 *                                     [--capital 1000000] [--ticks 30]
 *                                     [--tick-ms 8000] [--topup] [--contract <hex>]
 * Env:   AMM_HISTORY_DIR (default history)
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, renameSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, isAbsolute } from 'node:path';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

const argv = process.argv.slice(2);
const withUi = argv.includes('--with-ui');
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

const strategy = argValue('--strategy') ?? 'market-maker';
const capital = requireInt('--capital', 1_000_000);
const ticks = requireInt('--ticks', 30);
const tickMs = requireInt('--tick-ms', 8_000, { min: 1_000 });
const contract = argValue('--contract') ?? process.env.AMM_CONTRACT;
// The session resolves a relative AMM_HISTORY_DIR against its cwd (REPO) —
// mirror that here so rotation and the final reads hit the same directory.
const historyDir = (() => {
  const configured = process.env.AMM_HISTORY_DIR ?? 'history';
  return isAbsolute(configured) ? configured : join(REPO, configured);
})();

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

function sh(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: REPO, ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (c) => (stdout += c));
    child.stderr?.on('data', (c) => (stderr += c));
    child.on('error', (err) => resolve({ ok: false, code: null, stdout, stderr: `${stderr}${err.message}` }));
    child.on('close', (code) => resolve({ ok: code === 0, code, stdout, stderr }));
  });
}

/** Last non-blank line matching `re` from a JSONL/JSON buffer, parsed. */
function lastJsonLine(text, re) {
  for (const line of text.split('\n').reverse()) {
    if (!re.test(line)) continue;
    try {
      return JSON.parse(line);
    } catch {
      /* keep scanning */
    }
  }
  return null;
}

async function preflight() {
  const required = [
    ['node', '127.0.0.1', 9944],
    ['indexer', '127.0.0.1', 8088],
    ['proof-server', '127.0.0.1', 6300],
  ];
  const down = [];
  for (const [name, host, port] of required) {
    if (!(await tcpOpen(host, port))) down.push(`${name} :${port}`);
  }
  if (down.length > 0) {
    log(`localnet not reachable (${down.join(', ')}) — run: mn localnet up`);
    process.exit(1);
  }
  const mn = spawnSync('mn', ['--version'], { encoding: 'utf8' });
  if (mn.error) {
    log(`mn not on PATH (${mn.error.message}) — install the Midnight CLI`);
    process.exit(1);
  }
  // Fresh-deploy path only: the session's deployPool derives the pool-owner
  // key from the operator `mn serve` DApp-Connector WebSocket (ws://127.0.0.1:9932).
  // Reusing an existing contract skips deploy entirely, so the serve is optional there.
  if (!contract && !(await tcpOpen('127.0.0.1', 9932))) {
    log('operator serve :9932 down — starting `mn serve --approve-all --wallet devnet-main` (logs/serve-operator.log)');
    mkdirSync(join(REPO, 'logs'), { recursive: true });
    const logFd = openSync(join(REPO, 'logs', 'serve-operator.log'), 'a');
    const child = spawn('mn', ['serve', '--approve-all', '--wallet', 'devnet-main'], {
      cwd: REPO,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
    child.unref();
    closeSync(logFd);
    const deadline = Date.now() + 30_000;
    while (!(await tcpOpen('127.0.0.1', 9932))) {
      if (Date.now() > deadline) {
        log('operator serve did not open ws :9932 within 30s — see logs/serve-operator.log');
        process.exit(1);
      }
      await sleep(1_000);
    }
  }
  const agentsDist = join(REPO, 'agents', 'dist', 'index.js');
  if (!existsSync(agentsDist)) {
    log(`agents build missing (${agentsDist}) — run: pnpm --filter mn-amm-agents run build`);
    process.exit(1);
  }
  const cliTs = join(REPO, 'cli', 'src', 'cli.ts');
  if (!existsSync(cliTs)) {
    log(`cli entry missing (${cliTs})`);
    process.exit(1);
  }
  log('preflight ok · localnet + mn + agents build');
}

function rotateHistory() {
  if (!existsSync(historyDir)) {
    mkdirSync(historyDir, { recursive: true });
    return;
  }
  const parent = join(historyDir, '..');
  const archive = join(parent, `history.archive-${Date.now()}`);
  try {
    renameSync(historyDir, archive);
    log(`rotated ${historyDir} → ${archive}`);
  } catch (err) {
    log(`warning: could not rotate ${historyDir} (${err.message}) — continuing with existing history`);
  }
  mkdirSync(historyDir, { recursive: true });
}

/** Run `node cli/src/cli.ts pool-state --contract <hex> --json` once. */
async function cliPoolState(hex) {
  const result = await sh(process.execPath, [join(REPO, 'cli', 'src', 'cli.ts'), 'pool-state', '--contract', hex, '--json'], {
    timeout: 60_000,
  });
  if (!result.ok) return { ok: false, error: result.stderr.slice(0, 200) };
  try {
    const payload = JSON.parse(result.stdout);
    const a = Number(payload.reserveA);
    const b = Number(payload.reserveB);
    return { ok: true, reserveA: payload.reserveA, reserveB: payload.reserveB, price: a > 0 ? b / a : null, seeded: payload.seeded };
  } catch {
    return { ok: false, error: `unparseable pool-state: ${result.stdout.slice(0, 120)}` };
  }
}

async function main() {
  await preflight();
  rotateHistory();

  log(`starting session: strategy=${strategy} capital=${capital}A+${capital}B ticks=${ticks} tickMs=${tickMs}${topup ? ' topup' : ''}`);
  const sessionArgs = [
    join(REPO, 'agents', 'dist', 'index.js'),
    'session',
    '--strategy', strategy,
    '--capital', String(capital),
    '--ticks', String(ticks),
    '--tick-ms', String(tickMs),
  ];
  if (contract) sessionArgs.push('--contract', contract);
  if (topup) sessionArgs.push('--topup');
  const session = spawn(process.execPath, sessionArgs, { cwd: REPO });

  let ui = null;
  if (withUi) {
    log('starting UI dev server (npm run dev, ui/) — watch mode: Landing → "Watch live demo"');
    ui = spawn('npm', ['run', 'dev'], { cwd: join(REPO, 'ui') });
  }

  // Capture session output: forward to our stdout/stderr, extract the contract.
  let sessionOut = '';
  let sessionErr = '';
  let poolContract = contract ?? null;
  let watcher = null;
  let lastCliPrice = null;
  session.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    sessionOut += text;
    process.stdout.write(text);
    if (!poolContract) {
      const m = sessionOut.match(/session contract: ([0-9a-fA-F]{64})/);
      if (m) {
        poolContract = m[1].toLowerCase();
        log(`CLI watcher targeting pool ${poolContract.slice(0, 12)}…`);
        watcher = setInterval(() => {
          void cliPoolState(poolContract).then((r) => {
            if (r.ok) {
              lastCliPrice = r.price;
              log(`cli pool-state · price B/A = ${r.price === null ? 'n/a (unseeded)' : r.price.toFixed(6)} · reserveA=${r.reserveA} reserveB=${r.reserveB}`);
            } else {
              log(`cli pool-state failed: ${r.error}`);
            }
          });
        }, 10_000);
      }
    }
  });
  session.stderr.on('data', (chunk) => {
    sessionErr += chunk.toString();
    process.stderr.write(chunk);
  });

  const sessionCode = await new Promise((resolve) => session.on('close', resolve));
  if (watcher) clearInterval(watcher);
  if (ui) ui.kill('SIGTERM');
  if (sessionCode !== 0) {
    log(`session failed (exit ${sessionCode})${sessionErr ? `: ${sessionErr.slice(0, 300)}` : ''}`);
    process.exit(sessionCode ?? 1);
  }

  // Give the sampler/journal a beat to flush final lines, then summarize.
  await sleep(2_000);

  const resultsPath = join(historyDir, 'agents', 'results.json');
  if (existsSync(resultsPath)) {
    const { readFileSync } = await import('node:fs');
    const results = JSON.parse(readFileSync(resultsPath, 'utf8'));
    log('── results ─────────────────────────────────────────────');
    log(`pool ${results.contract?.slice(0, 12)}… · ${results.ticks} ticks × ${results.tickMs}ms`);
    for (const row of results.agents ?? []) {
      log(`${row.id.padEnd(6)} ${row.strategy.padEnd(15)} worth ${Math.round(row.startWorthA)} → ${Math.round(row.endWorthA)} A (${row.pnlPct.toFixed(2)}%) · swaps ${row.swaps} faucets ${row.faucets} errors ${row.errors}`);
    }
  }

  // CLI ↔ UI sync check: last CLI price vs the last sample the UI would read.
  const poolPath = join(historyDir, 'pool.jsonl');
  if (lastCliPrice !== null && existsSync(poolPath)) {
    const { readFileSync } = await import('node:fs');
    const lastSample = lastJsonLine(readFileSync(poolPath, 'utf8'), /"reserveA"/);
    if (lastSample) {
      const uiPrice = Number(lastSample.reserveA) > 0 ? Number(lastSample.reserveB) / Number(lastSample.reserveA) : null;
      const drift = uiPrice !== null ? Math.abs(uiPrice - lastCliPrice) : null;
      log(`── cli ↔ ui sync ───────────────────────────────────────`);
      log(`cli price ${lastCliPrice.toFixed(6)} · ui feed price ${uiPrice === null ? 'n/a' : uiPrice.toFixed(6)} · Δ ${drift === null ? 'n/a' : drift.toFixed(6)}`);
    }
  }
  log(`done — history in ${historyDir}${withUi ? ' (UI killed; restart with pnpm demo:agents:ui to rewatch)' : ''}`);
}

main().catch((err) => {
  log(`demo failed: ${err?.stack ?? err}`);
  process.exit(1);
});
