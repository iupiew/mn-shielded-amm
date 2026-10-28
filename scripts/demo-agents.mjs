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
 *      the CLI (`mn-amm pool-state`) so the demo proves CLI↔UI time sync.
 *      Once the session ticks, schedule executed CLI swaps as external flow —
 *      a quiet pool never moves on its own (the market-maker would hold
 *      "inside band" forever), the swaps journal as agent:'cli' in the
 *      dashboard feed, and the agent's mean then re-centers on the new price
 *   5. on exit, print the results table and the CLI-vs-UI price comparison
 *
 * Usage: node scripts/demo-agents.mjs [--with-ui] [--strategy market-maker]
 *                                     [--capital 1000000] [--ticks 30]
 *                                     [--tick-ms 8000] [--topup] [--contract <hex>]
 * Env:   AMM_HISTORY_DIR (default history)
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from 'node:fs';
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

/** One DApp-Connector round-trip: is the serve answering wallet requests? */
function serveRoundTrip(url, timeoutMs = 5_000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const done = (ok) => {
      try { ws.close(); } catch { /* already closed */ }
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getShieldedAddresses', params: {} })));
    ws.addEventListener('message', () => { clearTimeout(timer); done(true); });
    ws.addEventListener('error', () => { clearTimeout(timer); done(false); });
  });
}

function sh(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const { timeout, ...rest } = opts;
    const child = spawn(cmd, args, { cwd: REPO, ...rest });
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
      resolve({ ok: false, code: null, stdout, stderr, timedOut, timeout, ...extra });
    };
    child.on('error', (err) => settle({ stderr: `${stderr}${err.message}` }));
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ ok: code === 0, code, signal, stdout, stderr, timedOut, timeout });
    });
  });
}

/** Failure text for a sh() result: captured output plus why it failed (timeouts/kills leave stderr empty). */
function shReason(r, n = 200) {
  const out = (r.stderr || r.stdout || '').trim();
  const why = r.timedOut
    ? `timed out after ${Math.round((r.timeout ?? 0) / 1000)}s`
    : r.signal
      ? `killed by ${r.signal}`
      : r.code === null || r.code === undefined
        ? 'spawn failed'
        : `exit ${r.code}`;
  return out ? `${out.slice(0, n)} (${why})` : why;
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
    // 'w': truncate on auto-start — the log only ever appends otherwise.
    const logFd = openSync(join(REPO, 'logs', 'serve-operator.log'), 'w');
    const child = spawn('mn', ['serve', '--approve-all', '--wallet', 'devnet-main'], {
      cwd: REPO,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
    child.unref();
    closeSync(logFd);
    // Port-open isn't enough — the serve listens before the wallet syncs, and a
    // deploy against a mid-sync serve fails (DUST_REQUIRED etc). Wait for a real
    // DApp-Connector round-trip, up to ~60s.
    const deadline = Date.now() + 60_000;
    while (!(await serveRoundTrip('ws://127.0.0.1:9932'))) {
      if (Date.now() > deadline) {
        log('operator serve did not answer ws :9932 within 60s — see logs/serve-operator.log');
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
  const parent = join(historyDir, '..');
  // Cap archives: keep the newest ARCHIVE_KEEP runs for comparison, delete
  // older ones — rotation on every demo start used to pile up forever.
  const ARCHIVE_KEEP = 2;
  try {
    const archives = readdirSync(parent)
      .filter((name) => /^history\.archive-\d+$/.test(name))
      .sort();
    for (const stale of archives.slice(0, Math.max(0, archives.length - ARCHIVE_KEEP))) {
      rmSync(join(parent, stale), { recursive: true, force: true });
      log(`pruned old archive ${stale}`);
    }
  } catch {
    /* best-effort prune */
  }
  if (!existsSync(historyDir)) {
    mkdirSync(historyDir, { recursive: true });
    return;
  }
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
  // 120 s: cold TS+WASM startup of the CLI plus the serve round-trip can
  // stall past 60 s in the memory crunch right after a seed (run 3).
  const result = await sh(process.execPath, [join(REPO, 'cli', 'src', 'cli.ts'), 'pool-state', '--contract', hex, '--json'], {
    timeout: 120_000,
  });
  if (!result.ok) return { ok: false, error: shReason(result) };
  try {
    const payload = JSON.parse(result.stdout);
    const a = Number(payload.reserveA);
    const b = Number(payload.reserveB);
    return { ok: true, reserveA: payload.reserveA, reserveB: payload.reserveB, price: a > 0 ? b / a : null, seeded: payload.seeded };
  } catch {
    return { ok: false, error: `unparseable pool-state: ${result.stdout.slice(0, 120)}` };
  }
}

/**
 * External flow for the watched pool: an executed CLI swap, scheduled after
 * the agent's tick loop starts (capital already allocated — no prove
 * contention with setup). Trades serialize behind each other, journal into
 * history/trades.jsonl as agent:'cli' (the dashboard feed shows them next to
 * the agent's own swaps), and kick the strategy's moving mean off a flat
 * price. DEMO_CLI_TRADES=0 disables.
 */
const CLI_TRADES_MS = process.env.DEMO_CLI_TRADES === '0' ? [] : [15_000, 105_000];
let cliTradeQueue = Promise.resolve();
/** True while the trader runs a cli.ts process — the pool-state watcher skips its tick so only one heavy WASM-loaded spawn exists at a time. */
let cliBusy = false;

async function cliTrade(hex, index) {
  cliBusy = true;
  try {
    await runCliTrade(hex, index);
  } finally {
    cliBusy = false;
  }
}

async function runCliTrade(hex, index) {
  const side = index % 2 === 0 ? 'AtoB' : 'BtoA';
  const amount = '20000';
  const cli = join(REPO, 'cli', 'src', 'cli.ts');
  const label = `${side} ${amount} (${index + 1}/${CLI_TRADES_MS.length})`;
  const dry = await sh(process.execPath, [cli, 'swap', side, amount, '--contract', hex, '--json'], { timeout: 60_000 });
  let hasCoins = false;
  try {
    hasCoins = Boolean(JSON.parse(dry.stdout).spendableCoinAvailable);
  } catch {
    /* dry-run unparseable — faucet anyway */
  }
  if (!hasCoins) {
    log(`cli trader: no spendable coins — minting via faucet`);
    const mint = await sh(process.execPath, [cli, 'faucet', '--execute', '--contract', hex, '--json'], { timeout: 180_000 });
    if (!mint.ok) log(`cli trader: faucet failed: ${shReason(mint, 160)}`);
  }
  log(`cli trader: swap ${label} --execute (external flow)…`);
  const res = await sh(process.execPath, [cli, 'swap', side, amount, '--execute', '--contract', hex, '--json'], { timeout: 300_000 });
  if (!res.ok) {
    log(`cli trader: swap ${label} failed: ${shReason(res)}`);
    return;
  }
  let tx = null;
  try {
    tx = JSON.parse(res.stdout).txId;
  } catch {
    /* tx id optional */
  }
  log(`cli trader: swap ${label} landed${tx ? ` (tx ${tx.slice(0, 12)}…)` : ''} — watch the agent react next tick`);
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

  let poolContract = contract ?? null;

  // Capture session output: forward to our stdout/stderr, extract the contract.
  let sessionOut = '';
  let sessionErr = '';

  // Vite boots AFTER the contract is known so it can be handed the live
  // contract + localnet endpoints via env (Phase 2: the connect flow —
  // "Launch dashboard" — then talks to this localnet pool through Nightly).
  let ui = null;
  const startUi = () => {
    if (ui || !withUi) return;
    log(`starting UI dev server (npm run dev, ui/) — contract ${poolContract.slice(0, 12)}… on undeployed`);
    ui = spawn('npm', ['run', 'dev'], {
      cwd: join(REPO, 'ui'),
      detached: true,
      stdio: 'inherit',
      env: {
        ...process.env,
        VITE_MN_NETWORK: 'undeployed',
        VITE_MN_CONTRACT_ADDRESS: poolContract,
        VITE_MN_INDEXER_URI: 'http://127.0.0.1:8088/api/v4/graphql',
        VITE_MN_INDEXER_WS_URI: 'ws://127.0.0.1:8088/api/v4/graphql/ws',
        VITE_MN_PROVER_URI: 'http://127.0.0.1:6300',
      },
    });
  };
  if (poolContract) startUi();

  let watcher = null;
  let lastCliPrice = null;
  let cliTradesArmed = false;
  const tradeTimers = [];

  // The agents package logs to stderr (localnet.ts log()) while the demo
  // prints progress there too — match on a merged buffer fed by BOTH streams,
  // or the watcher never arms (it didn't, for two E2E runs).
  const armWatcher = () => {
    if (watcher) return;
    if (!poolContract) {
      const m = sessionOut.match(/session contract: ([0-9a-fA-F]{64})/);
      if (!m) return;
      poolContract = m[1].toLowerCase();
      startUi();
    }
    log(`CLI watcher targeting pool ${poolContract.slice(0, 12)}…`);
    // Serialized, 15 s cadence: each cli.ts spawn loads the Midnight WASM
    // stack (~400 MB) — overlapping one with an in-flight prove is how run 4
    // tipped the host into an OOM wave (serve + session + vite all killed).
    let poolStateBusy = false;
    watcher = setInterval(() => {
      if (poolStateBusy || cliBusy) return;
      poolStateBusy = true;
      void cliPoolState(poolContract)
        .then((r) => {
          if (r.ok) {
            lastCliPrice = r.price;
            log(`cli pool-state · price B/A = ${r.price === null ? 'n/a (unseeded)' : r.price.toFixed(6)} · reserveA=${r.reserveA} reserveB=${r.reserveB}`);
          } else {
            log(`cli pool-state failed: ${r.error}`);
          }
        })
        .finally(() => {
          poolStateBusy = false;
        });
    }, 15_000);
  };
  // Arm the external-flow swaps only once SOME agent has finished allocating
  // capital. Arming on the earlier "] session:" banner made run 4 fire a CLI
  // execute-prove on top of the mint/seed proves (host OOM wave). After
  // "allocated" the tick loop is read-only (flat pool → inside band), so the
  // CLI prove is the only heavy thing in flight.
  const armCliTrades = () => {
    if (!poolContract || cliTradesArmed || CLI_TRADES_MS.length === 0) return;
    if (!/\] allocated \d/.test(sessionOut)) return;
    cliTradesArmed = true;
    log(`agents allocated — scheduling ${CLI_TRADES_MS.length} CLI swap(s) as external flow`);
    CLI_TRADES_MS.forEach((delay, i) => {
      tradeTimers.push(
        setTimeout(() => {
          cliTradeQueue = cliTradeQueue.then(() => cliTrade(poolContract, i));
        }, delay),
      );
    });
  };

  session.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    sessionOut += text;
    process.stdout.write(text);
    armWatcher();
    armCliTrades();
  });
  session.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    sessionOut += text;
    sessionErr += text;
    process.stderr.write(text);
    armWatcher();
    armCliTrades();
  });

  const sessionCode = await new Promise((resolve) => session.on('close', resolve));
  if (watcher) clearInterval(watcher);
  tradeTimers.forEach(clearTimeout);
  if (ui) {
    const killUi = (sig) => {
      try {
        process.kill(-ui.pid, sig);
      } catch {
        try {
          ui.kill(sig);
        } catch {}
      }
    };
    killUi('SIGTERM');
    await sleep(2_000);
    killUi('SIGKILL');
  }
  if (sessionCode !== 0) {
    log(`session failed (exit ${sessionCode})${sessionErr ? `: ${sessionErr.slice(0, 300)}` : ''}`);
    process.exit(sessionCode ?? 1);
  }

  await cliTradeQueue.catch(() => {});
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
  // Refresh the CLI side first — the watcher's copy can predate a swap that
  // landed after its last 10s poll, which would read as drift but isn't.
  const poolPath = join(historyDir, 'pool.jsonl');
  if (poolContract) {
    const final = await cliPoolState(poolContract);
    if (final.ok) lastCliPrice = final.price;
  }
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
  process.stdout.write('', () => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

main().catch((err) => {
  log(`demo failed: ${err?.stack ?? err}`);
  process.exit(1);
});
