# Localnet demo — agentic trading (CLI + UI in sync)

## Single-agent demo (`pnpm demo:agents`)

`scripts/demo-agents.mjs` runs the trader story end-to-end against the localnet
docker stack: **pick a strategy → allocate capital → watch it trade**, with the
CLI and the web UI reading the same history feed.

```bash
mn localnet up                       # once: node :9944 · indexer :8088 · proof-server :6300
pnpm --filter mn-amm-agents run build   # the demo shells out to agents/dist
pnpm demo:agents                     # agent session + CLI pool-state watcher
pnpm demo:agents:ui                  # same, plus the UI dev server (watch mode)
```

After `mn localnet clean` (fresh chain) the operator wallet needs the one-time
README §3 bootstrap, or the deploy fails fast on a zero-NIGHT balance. The demo
auto-starts the operator serve if :9932 is down, but funding is manual:

```bash
mn airdrop 100000 --wallet devnet-main   # NIGHT for fees (undeployed-only command)
mn dust register --wallet devnet-main    # fee-token dust, 1–3 min on first run
```

What it does:

1. Preflights localnet ports, `mn` on PATH and the agents build.
2. Rotates `history/` → `history.archive-<ts>/` so the demo starts clean.
3. Starts `agents/… session --strategy market-maker --capital 1000000 --ticks 30
   --tick-ms 8000` in the background — the session deploys + seeds its own
   faucet-open pool (or reuses `--contract`/`AMM_CONTRACT`), faucets the
   capital once (no implicit top-up; `--topup` opts in) and trades each tick.
4. Parses the printed `session contract: <hex>` and polls the **same pool via
   the CLI** (`mn-amm pool-state --json`) every 10s — proving the CLI reads
   what the UI chart samples.
5. On exit prints the results table (`history/agents/results.json`) and a
   CLI↔UI price comparison (last CLI price vs the last `pool.jsonl` sample).

With `--with-ui` (`pnpm demo:agents:ui`) the UI dev server starts too: open
the landing page → **Watch live demo** → the app view shows only the Chart +
Agents tabs, fed from `/history/agents/*` — the agent card fills in live
(net-worth chart, counters, last decision) and the price chart shows the
agent's swaps as markers.

Flags: `--strategy <id>` (`pnpm --filter mn-amm-agents run demo` lists them;
short slugs `mm`/`mr`/`rnd` work too) · `--capital <n>` (per side, atomic
units) · `--ticks <n>` · `--tick-ms <n>` (min 1000) · `--topup` ·
`--contract <hex>` (skip deploy/seed).

Runtime: fresh deploy **10–25 min** (deploy ~1–4 min, then one prove per
action on the single-worker proof server). Re-runs with `AMM_CONTRACT` reuse
the pool (~2–3 min faster per agent).

Via the CLI directly (same protocol, no orchestrator):

```bash
node cli/src/cli.ts agent strategies [--json]
node cli/src/cli.ts agent run --strategy market-maker --capital 1000000 --ticks 10 --tick-ms 8000
node cli/src/cli.ts agent status          # live.json + latest net worth per agent
```

`agent run` is localnet-only and needs the agents build; without
`--contract`/`--pool`/`AMM_CONTRACT` the session deploys its own pool.
Executed CLI mutations (`swap|faucet|seed|add-liquidity|remove-liquidity
--execute`) journal to `history/trades.jsonl` with `agent: "cli"`, so they
show up in the UI chart alongside agent trades.

## Three-bot demo (`pnpm --filter mn-amm-agents run demo`)

Deploys a faucet-open pool, mints + seeds it, then runs three scripted bots
against it through their own `mn serve` instances:

| id | strategy | behavior |
|---|---|---|
| `mm` | market-maker | 25k clips, sells A above / buys A below a 0.4% band around the recent average price |
| `mr` | mean-reversion | 80k clips, fades >1% dislocations from the running average |
| `rnd` | random baseline | p=0.35 per tick, random side, clip ≤40k — the control group a real strategy should beat |

All three top up 500k A+B via the contract faucet when both sides are dust
(<100k). Net worth is marked in A-units (coins + B·price + LP claim) and
charted per agent.

## Run it

```bash
# one-time (or after `mn localnet clean`): start the stack
mn localnet up                      # node :9944 · indexer :8088 · proof-server :6300

# full demo (fresh deploy + mint + seed + trade)
pnpm --filter mn-amm-agents run demo

# or reuse an existing seeded pool (skips deploy/seed — much faster)
AMM_CONTRACT=<hex-address> pnpm --filter mn-amm-agents run demo
```

Expected runtime with a fresh deploy: **10-25 min** (deploy ~1-4 min, seed
~1 min, then trading). Each swap/faucet proves on the local proof server
(single worker) — budget ~1-3 min per action on a modest box. Re-runs with
`AMM_CONTRACT` and funded wallets skip airdrops + dust registration
(~2-3 min saved per agent).

Outputs land in `history/` (gitignored, override with `AMM_HISTORY_DIR`):

- `history/agents/results.json` — final table: start/end net worth, PnL%,
  vs-baseline %, ticks/swaps/faucets/errors per agent
- `history/agents/{mm,mr,rnd}.jsonl` — net-worth samples (one per tick)
- `history/pool.jsonl` — price/reserve samples from the shared PriceSampler
- `history/trades.jsonl` — every settled action (TradeJournal)

The web UI Chart tab and TUI chart pane read the same files — start either
while the demo runs to watch it live (UI dev server:
`pnpm --filter mn-amm-ui run dev`, middleware serves `history/*.jsonl` in dev only).

## Environment knobs

| var | default | meaning |
|---|---|---|
| `AGENT_TICKS` | 15 | tick loop iterations per agent |
| `AGENT_TICK_MS` | 20000 | sleep between ticks (actions also take prove time on top) |
| `AMM_CONTRACT` | — | reuse a deployed pool; skips deploy + mint/seed |
| `AMM_HISTORY_DIR` | `history` | history feed directory |
| `AMM_NETWORK_ID` | `undeployed` | localnet |
| `AMM_MANAGED_DIR` | `contract/managed/pool` | compiled artifacts (must match the deployment) |
| `AMM_PROOF_SERVER` | `http://127.0.0.1:6300` | local proof server |
| `AMM_SERVE_URL` | `ws://127.0.0.1:9932` | operator serve (mint/seed only; agents get their own :9950-9952) |

## How it works

1. `requireLocalnet()` probes node/indexer/proof-server ports directly —
   `mn localnet status` is flaky under load, ports don't lie.
2. Optional fresh deploy via `scripts/owner-args.mjs --faucet-open` +
   `mn contract deploy`; mint + seed through the shared api
   (`createNodeAmm` with per-connection LevelDB `storeSuffix`).
3. Per agent: named wallet (`agent-mm`/`agent-mr`/`agent-rnd`), airdrop
   (skipped when funded), dust registration (skipped when registered), own
   `mn serve --approve-all` on :9950+i.
4. Shared `PriceSampler` (10s heartbeat on the seeded pool) feeds recent
   prices to every strategy; `TradeJournal` records settled actions.
5. Each `AgentRunner` ticks: read pool + balance → maybe faucet → strategy
   decision → swap → journal + net-worth sample. Proving actions (swap,
   faucet) run through a shared `ProveGate` — one in-flight prove across all
   agents (see gotchas for why).
6. After `AGENT_TICKS × AGENT_TICK_MS`, runners stop, reports aggregate into
   `results.json`, and the table prints (PnL% and vs-random baseline). The
   absolute PnL% is mostly price-path noise on a short run; `vs random` is
   the metric that differentiates strategies.

## Gotchas (learned the hard way)

- **Never spawnSync `mn balance` in a tick loop.** It blocks the whole event
  loop ~10s per call; three agents starved their own ticks to zero. Agent
  connections use `syncWallet: false` + `syncWalletCacheAsync` after each
  action (`api/src/amm/wallet-cache.ts`).
- **Serialize proves across agents (`ProveGate`).** On an 8 GB host, one
  prove peaks the local proof server near 2 GB; when reacting strategies fire
  simultaneously (mm + mr after a price move), the piled-up prove requests
  trip the kernel OOM killer, which SIGKILLs the proof server mid-prove and
  fails every in-flight swap ("'prove' returned an error: FetchError"). The
  localnet compose file documents this mode. Client-side serialization keeps
  the peak at a single proof; the single-worker proof server would only queue
  concurrent requests anyway.
- **LevelDB is exclusive per directory.** `levelPrivateStateProvider` opens
  and closes the db on every op; in-process instances must get distinct
  `midnightDbName` via `storeSuffix` or concurrent submits race the lock
  ("Database failed to open").
- **`contractStateObservable({type:'latest'})` is silent on idle pools** —
  it only emits on the next contract tx. Use `queryContractState()` for
  point reads (`readContractState` in `api/src/amm/api.ts`).
- Long-lived daemons must launch `setsid nohup … < /dev/null & disown` —
  plain `nohup &` dies with the shell that started it.
- `pkill -f <pattern>` kills its own shell if the pattern matches the
  command line — use a bracket trick (`serve --port 995[0-2]`). Likewise
  `pgrep -f` can match its own wrapper; prefer port probes.
- Wallet + pool state persist across demo re-runs (docker volumes); agent
  wallets keep their coins, so re-runs skip airdrops and start from the
  previous end state. Use `mn localnet clean` (destructive!) for a truly
  fresh chain.
