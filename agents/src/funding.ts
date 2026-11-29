/**
 * Localnet funding + serve helpers for agent wallets. Each agent gets its
 * own named wallet, an airdrop of NIGHT (free on undeployed), dust for
 * fees, and a dedicated `mn serve` instance on its own port — createNodeAmm
 * talks to that serve for shielded addresses / balancing / submission.
 * @module
 */

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface AgentWalletSpec {
  readonly id: string;
  readonly walletName: string;
  /** WebSocket port for this agent's `mn serve`. */
  readonly servePort: number;
  /** NIGHT airdropped for fees. */
  readonly airdropNight: number;
}

export interface AgentWallet extends AgentWalletSpec {
  readonly serveUrl: string;
}

const BASE_SERVE_PORT = 9950; // 9932 operator · 9933 TUI · 9944 localnet node → agents start at 9950

export function agentWalletSpecs(ids: readonly string[], airdropNight = 2000): AgentWalletSpec[] {
  return ids.map((id, i) => ({
    id,
    walletName: `agent-${id}`,
    servePort: BASE_SERVE_PORT + i,
    airdropNight,
  }));
}

interface RunResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

function run(cmd: string, args: readonly string[], timeoutMs = 120_000): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, stdout, stderr });
    });
  });
}

/** Create the wallet if missing; fund + register dust (idempotent). */
export async function ensureAgentWallet(spec: AgentWalletSpec, log: (msg: string) => void): Promise<void> {
  let list = await run('mn', ['wallet', 'list', '--json']);
  if (!list.ok) {
    // Right after a pool seed the host is memory-crunched (session WASM +
    // proving + vite) and the short-lived mn child can stall out and get
    // SIGKILLed by its own timeout with empty stderr — the runbook's
    // "transient failures, re-run once" rule.
    await new Promise((resolve) => setTimeout(resolve, 5000));
    list = await run('mn', ['wallet', 'list', '--json']);
  }
  if (!list.ok) throw new Error(`mn wallet list failed: ${list.stderr.slice(0, 200)}`);
  const wallets = (JSON.parse(list.stdout) as { wallets?: { name: string }[] }).wallets ?? [];
  if (!wallets.some((w) => w.name === spec.walletName)) {
    log(`[${spec.id}] generating wallet ${spec.walletName}`);
    const gen = await run('mn', ['wallet', 'generate', spec.walletName]);
    if (!gen.ok) throw new Error(`wallet generate ${spec.walletName} failed: ${gen.stderr.slice(0, 200)}`);
  }
  // Airdrop only when the wallet is actually broke — re-runs skip ~2min of
  // genesis proofs. `mn balance` also refreshes the coin cache as a side effect.
  const bal = await run('mn', ['balance', '--json', '--wallet', spec.walletName], 90_000);
  let night = Number.NaN;
  try {
    night = Number((JSON.parse(bal.stdout) as { unshielded?: { NIGHT?: string } }).unshielded?.NIGHT ?? 'NaN');
  } catch {
    // unparseable → treat as broke
  }
  if (!Number.isFinite(night) || night < 100) {
    log(`[${spec.id}] airdropping ${spec.airdropNight} NIGHT`);
    const drop = await run('mn', ['airdrop', String(spec.airdropNight), '--wallet', spec.walletName], 240_000);
    if (!drop.ok) throw new Error(`airdrop ${spec.walletName} failed: ${(drop.stderr || drop.stdout).slice(-300)}`);
  } else {
    log(`[${spec.id}] has ${night.toFixed(0)} NIGHT — skipping airdrop`);
  }
  // Dust registration is slow (1-3 min) and errors when already registered —
  // check first so re-runs skip it.
  const dust = await run('mn', ['dust', 'status', '--json', '--wallet', spec.walletName]);
  const dustOk = dust.ok && /"dustAvailable"\s*:\s*true|"available"\s*:\s*true|"yes"/i.test(dust.stdout);
  if (!dustOk) {
    log(`[${spec.id}] registering dust (1-3 min)`);
    const reg = await run('mn', ['dust', 'register', '--wallet', spec.walletName], 300_000);
    if (!reg.ok) log(`[${spec.id}] dust register: ${reg.stderr.slice(0, 160)} (continuing)`);
  }
}

const serveChildren = new Map<string, ReturnType<typeof spawn>>();

/**
 * Preprod agent identity: the ONE shared wallet (no NIGHT faucet on preprod —
 * funding is manual per wallet, and a fresh wallet needs a 1h+ shielded sync).
 * All named agents trade through this wallet; names live in our journal.
 */
export interface PreprodWalletSpec {
  readonly walletName: string;
  readonly serveUrl: string;
  readonly servePort: number;
}

export function preprodWalletSpec(): PreprodWalletSpec {
  const serveUrl = process.env.AMM_SERVE_URL ?? 'ws://127.0.0.1:9933';
  const walletName = process.env.AMM_WALLET ?? 'mn-amm-agent';
  const servePort = Number(new URL(serveUrl).port || 80);
  return { walletName, serveUrl, servePort };
}

/** Verify the shared preprod wallet: exists, has NIGHT, dust registered. */
export async function ensurePreprodWallet(log: (msg: string) => void): Promise<PreprodWalletSpec> {
  const spec = preprodWalletSpec();
  const list = await run('mn', ['wallet', 'list', '--json']);
  if (!list.ok) throw new Error(`mn wallet list failed: ${list.stderr.slice(0, 200)}`);
  const wallets = (JSON.parse(list.stdout) as { wallets?: { name: string }[] }).wallets ?? [];
  if (!wallets.some((w) => w.name === spec.walletName)) {
    throw new Error(`wallet ${spec.walletName} missing — preprod wallets are funded manually (docs/runbook.md)`);
  }
  const bal = await run('mn', ['balance', '--json', '--network', 'preprod', '--wallet', spec.walletName], 120_000);
  let night = Number.NaN;
  try {
    night = Number((JSON.parse(bal.stdout) as { unshielded?: { NIGHT?: string } }).unshielded?.NIGHT ?? 'NaN');
  } catch {
    // unparseable → treat as broke
  }
  if (!Number.isFinite(night) || night < 10) {
    throw new Error(`wallet ${spec.walletName} has ${Number.isFinite(night) ? night.toFixed(2) : 'unknown'} NIGHT — fund it manually before the demo (docs/runbook.md § funding)`);
  }
  log(`[preprod] wallet ${spec.walletName} has ${night.toFixed(2)} NIGHT`);
  const dust = await run('mn', ['dust', 'status', '--json', '--network', 'preprod', '--wallet', spec.walletName]);
  const dustOk = dust.ok && /"dustAvailable"\s*:\s*true|"available"\s*:\s*true|"yes"/i.test(dust.stdout);
  if (!dustOk) {
    log(`[preprod] dust not available — registering (1-3 min)`);
    const reg = await run('mn', ['dust', 'register', '--network', 'preprod', '--wallet', spec.walletName], 300_000);
    if (!reg.ok) log(`[preprod] dust register: ${reg.stderr.slice(0, 160)} (continuing)`);
  }
  return spec;
}

/** Start `mn serve --approve-all` for the wallet; wait until the port answers. */
export async function startAgentServe(spec: AgentWalletSpec, logDir: string, log: (msg: string) => void): Promise<AgentWallet> {
  await mkdir(logDir, { recursive: true });
  const logPath = join(logDir, `serve-${spec.id}.log`);
  await writeFile(logPath, `# mn serve --port ${spec.servePort} --wallet ${spec.walletName}\n`);
  const child = spawn(
    'mn',
    ['serve', '--port', String(spec.servePort), '--wallet', spec.walletName, '--approve-all'],
    { detached: true, stdio: ['ignore', 'ignore', 'ignore'] },
  );
  child.unref();
  serveChildren.set(spec.id, child);
  const serveUrl = `ws://127.0.0.1:${spec.servePort}`;
  // Wait for the websocket to accept connections (up to ~30s).
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (await portOpen(spec.servePort)) {
      log(`[${spec.id}] serve up on ${serveUrl}`);
      break;
    }
    if (Date.now() > deadline) throw new Error(`serve for ${spec.walletName} did not open port ${spec.servePort}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { ...spec, serveUrl };
}

async function portOpen(port: number): Promise<boolean> {
  const { connect } = await import('node:net');
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    setTimeout(() => done(false), 2000);
  });
}

/** Stop all serves we started (SIGTERM the detached groups). */
export async function stopAgentServes(): Promise<void> {
  for (const [id, child] of serveChildren) {
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          // already gone
        }
      }
    }
    serveChildren.delete(id);
  }
  await new Promise((r) => setTimeout(r, 500));
}
