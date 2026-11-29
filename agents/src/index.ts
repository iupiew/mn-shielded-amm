/**
 * mn-amm-agents — scripted strategy bots over the shared AMM api.
 *
 * Subcommands:
 *   demo                  Localnet demo: fresh pool → three agents (market-maker,
 *                         mean-reversion, random baseline) trade head-to-head →
 *                         results table vs the random baseline.
 *   session --strategy X  Plug'n'play: one strategy, one capital allocation, N
 *                         ticks (behind `mn-amm agent run`).
 *   strategies            List the strategy catalog (id, blurb, default capital).
 *
 * History flows through the shared JSONL feed (`history/`), so the web UI
 * Chart + Agents tabs and the TUI chart pane show the run live.
 * @module
 */

import { normalizeNetwork } from 'mn-amm-api/dist/api/src/amm/network.js';
import { log } from './localnet.js';
import { stopAgentServes } from './funding.js';
import { pickCounters, runSession, SessionHost, writeResults, writeRunMeta, type ResultRow, type RunMeta } from './session.js';
import { parseSessionArgs } from './session-args.js';
import { STRATEGY_REGISTRY, type StrategyMeta } from './strategies.js';

const HISTORY_DIR = process.env.AMM_HISTORY_DIR ?? 'history';
const TICK_MS = Number(process.env.AGENT_TICK_MS ?? 20_000);
const TICKS = Number(process.env.AGENT_TICKS ?? 15);

async function demo(): Promise<void> {
  const host = await SessionHost.create({ historyDir: HISTORY_DIR }, log);

  const ids = ['mm', 'mr', 'rnd'];
  const metas: StrategyMeta[] = ['market-maker', 'mean-reversion', 'random'].map(
    (id) => STRATEGY_REGISTRY.find((m) => m.id === id)!,
  );
  const runMeta: RunMeta = {
    startedTs: new Date().toISOString(),
    status: 'running',
    network: host.network,
    contract: host.contract,
    ticks: TICKS,
    tickMs: TICK_MS,
    agents: ids.map((id, i) => ({ id, name: id, strategy: metas[i]!.id })),
  };
  await writeRunMeta(host.historyDir, runMeta);
  let completed = false;
  try {
    const wallets = [];
    for (const id of ids) wallets.push(await host.prepareAgent(id, log));

    // One shared gate (host.proveGate): proves serialize across agents.
    // Without it, reacting strategies fire simultaneously after a price move
    // and the concurrent prove payloads OOM the local proof server.
    const runners = wallets.map((wallet, i) =>
      host.createRunner({
        wallet,
        strategy: metas[i]!.create(),
        tickMs: TICK_MS,
        seed: 1000 + i * 97,
        // Demo capital model: agents faucet themselves when dust (the
        // historical behavior); sessions use an explicit allocation instead.
        topup: true,
        log,
      }),
    );

    log(`connecting ${runners.length} agents…`);
    for (const runner of runners) await runner.connect();
    for (let i = 0; i < runners.length; i += 1) {
      await host.live.upsert({
        id: ids[i]!,
        strategy: metas[i]!.id,
        label: metas[i]!.label,
        contract: host.contract,
        startedTs: new Date().toISOString(),
        status: 'running',
      });
    }
    // The tick stagger only offsets loop starts; the prove gate is what keeps
    // actions from stacking once prove latency desynchronizes ticks.
    runners.forEach((runner, i) => setTimeout(() => runner.start(), (i * TICK_MS) / 3));

    log(`running ${TICKS} ticks × ${TICK_MS / 1000}s per agent (≈${Math.ceil((TICKS * TICK_MS) / 60_000)} min)…`);
    const heartbeat = setInterval(() => {
      for (const runner of runners) void host.live.heartbeat(runner.status().id, pickCounters(runner.status()));
    }, Math.max(2_000, Math.floor(TICK_MS / 2)));
    await new Promise((r) => setTimeout(r, TICKS * TICK_MS + TICK_MS));
    clearInterval(heartbeat);
    await Promise.all(runners.map((r) => r.stop()));

    const reports = await Promise.all(runners.map((r) => r.report()));
    const baseline = reports.find((r) => r.strategy === 'random');
    const rows: ResultRow[] = reports.map((r) => ({
      ...r,
      pnlPct: r.startWorthA > 0 ? ((r.endWorthA - r.startWorthA) / r.startWorthA) * 100 : 0,
      vsBaseline: baseline && baseline.endWorthA > 0 ? ((r.endWorthA - baseline.endWorthA) / baseline.endWorthA) * 100 : null,
    }));
    for (const runner of runners) await host.live.markStopped(runner.status().id);
    await writeResults(host.historyDir, {
      ts: new Date().toISOString(),
      network: host.network,
      contract: host.contract,
      ticks: TICKS,
      tickMs: TICK_MS,
      agents: rows,
    });
    completed = true;

    log('── results ─────────────────────────────────────────────');
    log('agent  strategy        start(A)    end(A)     PnL%     vs random');
    for (const r of rows) {
      log(
        `${r.id.padEnd(6)} ${r.strategy.padEnd(14)} ${r.startWorthA.toFixed(0).padStart(10)} ${r.endWorthA.toFixed(0).padStart(10)} ${r.pnlPct.toFixed(2).padStart(8)} ${r.vsBaseline === null ? '     —' : `${r.vsBaseline.toFixed(2).padStart(8)}%`}`,
      );
    }
    log(`actions: ${rows.map((r) => `${r.id}=${r.swaps}sw/${r.faucets}fa/${r.errors}err`).join(' ')}`);
    log(`history: ${HISTORY_DIR}/ (pool · trades · agents/*.jsonl · agents/results.json)`);
  } finally {
    await writeRunMeta(host.historyDir, {
      ...runMeta,
      status: completed ? 'done' : 'failed',
      endedTs: new Date().toISOString(),
    }).catch((error) => log(`run-meta update failed: ${String(error).slice(0, 120)}`));
    await host.close();
  }
}

async function session(argv: readonly string[]): Promise<void> {
  const flags = parseSessionArgs(argv);
  const strategyId = flags.strategy ?? '';
  if (!strategyId) throw new Error('session requires --strategy <id> (see: mn-amm agent strategies)');
  const result = await runSession({
    strategyId,
    agentId: flags.id,
    agentName: flags.name,
    network: flags.network !== undefined ? normalizeNetwork(flags.network) : undefined,
    capitalA: flags.capitalA,
    capitalB: flags.capitalB,
    ticks: flags.ticks,
    tickMs: flags.tickMs,
    contract: flags.contract,
    topup: flags.topup,
    log,
  });
  const r = result.report;
  await writeResults(result.historyDir, {
    ts: new Date().toISOString(),
    network: result.network,
    contract: result.contract,
    ticks: r.ticks,
    tickMs: flags.tickMs ?? 20_000,
    agents: [{ ...r, pnlPct: result.pnlPct, vsBaseline: null }],
  });
  log('── session result ───────────────────────────────────────');
  log(`agent ${r.id} · ${r.strategy} · contract ${result.contract.slice(0, 12)}…`);
  log(`ticks ${r.ticks} · swaps ${r.swaps} · faucets ${r.faucets} · errors ${r.errors}`);
  log(`worth: ${r.startWorthA.toFixed(0)} → ${r.endWorthA.toFixed(0)} A (${result.pnlPct.toFixed(2)}%)`);
}

function strategies(json: boolean): void {
  const rows = STRATEGY_REGISTRY.map((m) => ({
    id: m.id,
    agentId: m.agentId,
    label: m.label,
    blurb: m.blurb,
    defaultCapitalA: m.defaultCapitalA.toString(),
    defaultCapitalB: m.defaultCapitalB.toString(),
  }));
  if (json) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }
  for (const r of rows) {
    process.stdout.write(`${r.id.padEnd(16)} (${r.agentId})  capital ${r.defaultCapitalA}A+${r.defaultCapitalB}B\n  ${r.blurb}\n`);
  }
}

const command = process.argv[2];
const rest = process.argv.slice(3);
if (command === 'demo') {
  demo().catch((error) => {
    log(`demo failed: ${error instanceof Error ? error.message : String(error)}`);
    void stopAgentServes().finally(() => process.exit(1));
  });
} else if (command === 'session') {
  session(rest).catch((error) => {
    log(`session failed: ${error instanceof Error ? error.message : String(error)}`);
    void stopAgentServes().finally(() => process.exit(1));
  });
} else if (command === 'strategies') {
  strategies(rest.includes('--json'));
} else {
  process.stderr.write('usage: mn-amm-agents demo | session --strategy <id> [options] | strategies [--json]\n');
  process.exit(1);
}
