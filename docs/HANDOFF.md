# HANDOFF — mn-amm (verified 2026-10-20)

Single source of orientation for this repo. Everything here was checked against
code or live state on 2026-10-18; live-state items re-verified 2026-10-19/20
(preprod attempt 13, TUI live pass). Anything not re-verified is marked
**UNVERIFIED**.
Never paste seeds/keys/full addresses into docs — redact to
`<first8>…`.

## Architecture

| Workspace | What it is |
|---|---|
| `contract/` | CompactCircuits `pool.compact`: constant-product (x·y=k) shielded AMM. Two self-minted test tokens (A/B) with colors derived in-circuit. Deploy-time faucet gate: ledger var `_faucetOpen` disclosed by the constructor; `faucet` circuit asserts it (`contract/pool.compact:46-50`). `pause`/`unpause` gated on `ZOwnablePK` (owner = sha256(coinPk‖coinPk)). Managed artifacts in `contract/managed/pool` — must match the deployed instance or every command fails with "mismatched verifier keys" (see Failure modes). |
| `api/` | Library: provider wiring for localnet (`node.ts`, localhost indexer/proof) and preprod (`preprod.ts`, Blockfrost + hosted ProofStation), policy guard (`policy/`), pool registry (`pools.json`), math, prove-retry, wallet cache. `mn-amm-api` has no direct deps of its own (relies on workspace-hoisted `@midnight-ntwrk/*`). |
| `cli/` | `npx mn-amm …` single-file CLI (`cli/src/cli.ts`). All pool commands (`quote`, `swap`, `seed`, `faucet`, `add/remove-liquidity`, `pause/unpause`, `balance`, `pool-state`, `pools deploy/remove/list`). Env: `AMM_SERVE_URL` (default `ws://127.0.0.1:9932` — preprod runs on `:9933`, always set it), `AMM_WALLET`, `AMM_PROOF_URL`, `AMM_POLICY_*`. Exit codes: `0` ok, `2` usage, `3` POLICY_DENIED (see `docs/cli-schema.md`, parity-tested by `cli/test/cli-schema.test.ts`). |
| `mcp-server/` | Stdio MCP server (`npx mn-amm-mcp`) exposing 8 agent-safe tools (`amm_pool_state`, `amm_quote`, `amm_balance`, `amm_policy_status`, `amm_swap`, `amm_add_liquidity`, `amm_remove_liquidity`, `amm_faucet`). Every tool call appends one JSONL audit line (`AMM_MCP_AUDIT_FILE`, default `<cwd>/mcp-audit.jsonl`). Enforces the same file policy guard as the CLI. |
| `ui/` | React + Vite dashboard (Swap/Pools/Liquidity/Mint tabs) over `api/src/amm/browser.ts` (in-browser wallet, read-only via indexer + in-browser vault; mutations dry-run-first). |

## Strategy runner / agents

**Done (P1–P5, 2026-10-20).** `agents/` workspace: `strategies.ts` (pure
decisions: market-maker 25k clips ±0.4% band, mean-reversion 80k clips ±1%,
random baseline p=0.35 clip≤40k; `maybeFaucet` only when both sides <100k),
`funding.ts` (per-agent wallets + own `mn serve --approve-all` on :9950+i,
airdrop skipped when funded ≥100 NIGHT, dust skipped when registered),
`runner.ts` (AgentRunner tick loop: read → maybeFaucet → decide → swap →
journal + net-worth sample; `syncWallet: false` + async wallet-cache refresh
after each action — never spawnSync in the tick loop), `index.ts` demo
orchestration. 14 agent tests green. Policy guard + MCP remain the
programmatic agent surface. Demo: `pnpm --filter mn-amm-agents run demo` (see
`docs/demo.md` — fresh deploy or `AMM_CONTRACT` reuse; results in
`history/agents/results.json`; PnL% + vs-random baseline table).

**Roadmap status** (approved 2026-10-20): P1 history core ✅ (`api/src/amm/history.ts` PriceSampler +
TradeJournal + `history-core.ts` parsers, 61 api tests green) → P2 UI Chart
tab ✅ (5th tab, hand-rolled SVG, vite dev middleware serves
`/history/*.jsonl`) → P3 TUI mirror ✅ (Liquidity pane with auto-B at pool
ratio + Chart pane with braille sparkline; TUI runs PriceSampler +
TradeJournal on connect so history fills while it's open) → P4 `agents/`
workspace ✅ → P5 localnet demo ✅ (demo9 on pool `a95308…`: 3 agents, 4
swaps landed, 0 errors — market-maker sold into the random agent's price
spike, mean-reversion faded the +4.3% dislocation, vs-random baseline
computed; shared `ProveGate` serializes proves — concurrent proves OOM-kill
the proof server on this 8 GB host; airdrop/dust skips, tick loop with async
balance refresh, per-`storeSuffix` `midnightDbName`; results in
`history/agents/results.json`; see `docs/demo.md`). Sandbox = localnet docker (free airdrop funding
per wallet); preprod stays manual-NIGHT-per-wallet (no faucet). Shared feed:
`history/pool.jsonl` + `history/trades.jsonl` (gitignored), overridable via
`AMM_HISTORY_DIR`. Final P1–P5 commit awaits user approval.

## Policy guard (what it does today)

- `api/src/policy/file-guard.ts`: config `AMM_POLICY_FILE` (default
  `<cwd>/policy.json`), state `AMM_POLICY_STATE` (default `<cwd>/policy-state.json`),
  kill switch `AMM_POLICY_HALT=1|true`. Missing file = permissive.
- Enforced server-side in `api/src/amm/api.ts` before tx build (deny never
  proves): per-action caps (`caps.swapIn` etc.), rolling window
  (`windowSeconds` + `maxWindowActions`; `record()` is a no-op without
  `windowSeconds` — intentional), global `halted`.
- Deny surfaces as exit 3 + `{"code":"POLICY_DENIED","message":"policy cap: …"}`.
- **Known doc/code mismatch:** `docs/cli-schema.md` lists a `PAUSED` exit code
  and `AmmError('PAUSED')` exists in `api/src/amm/types.ts`, but `PAUSED` is
  never thrown. Paused-pool attempts fail as `INTERNAL: failed assert:
  Pausable: paused` (proven on localnet 2026-10-18). Fix deferred (Phase 2+).

## Pinned versions (verified 2026-10-18)

- Node v24.21.0 (fnm), npm workspaces (`contract, api, ui, cli, tui,
  mcp-server`).
- `@midnight-ntwrk/midnight-js-*` 4.1.1, `ledger-v8` 8.1.0,
  `compact-runtime` 0.16.0, `compact-js` 2.5.1.
- `compact` CLI 0.5.2, `mn` CLI 0.5.2.
- TUI: `ink` 7.1.1 (react 19.2.7) — chosen 2026-10-20 (ink 8 pulls react
  19.2.x anyway; 7.1.1 is what's verified live). `blessed` family
  unmaintained since 2022.

## What is proven (live-tested)

- **Localnet end-to-end** (2026-10-18, pool `open`, contract `5bdd1e0a…`):
  deploy (faucet open) → seed 1M/1M → owner `pause` → agent faucet denied
  (`failed assert: Pausable: paused`, INTERNAL) → agent-signed `pause` denied
  (`failed assert: ZOwnablePK: caller is not the owner`) → unpause →
  agent faucet ok → POLICY_DENIED cap (`swap amountIn 100000 exceeds cap 10000`,
  exit 3, pre-build) → positive-control swap ok → rolling-window deny on 2nd
  swap in-window.
- **MCP stdio smoke** against localnet: initialize → `mn-amm-mcp 0.1.0`,
  8 tools listed, live `pool_state`, `policy_status`, over-cap `swap` denied,
  JSONL audit written.
- **Preprod green path** (2026-10-19, harness attempt 13, pool `preprod-open`,
  contract `763da12c…`): steps 1-5 green — pool-state read, faucet (the new
  submit-retry proven live: serve submit failed → node-RPC resubmit landed),
  seed (`ALREADY_SEEDED` tolerated — pool already seeded), state, swap
  A→B 10000. Recipe: local prove `:6300` + hosted balance-only
  `api-preprod.1am.xyz` + Blockfrost via bf-proxy `:8546` + serve `:9933`.
- **Preprod building blocks**: deploy script; faucet/seed/swap ran 2026-10-10
  against the old pool `2f557cf5…` (partial; harness died at step 6).
- **Faucet gate**: circuit-level assert, CLI + deploy script default CLOSED
  (`cli.ts:306`, `preprod-deploy.mjs`); `--faucet-open` opt-in.

## What is stubbed / missing

- Strategy runner — replaced by the roadmap above (agents/ workspace, P4).
- **TUI built** (2026-10-20, `tui/` workspace, ink 7.1.1): dashboard, swap,
  liquidity, mint, chart, activity panes; live-verified on preprod — real
  data, exact quote, on-chain mint (3m40s), error path survived, clean exit.
  Liquidity: one digit field, B auto-matched at pool ratio, `x` toggles
  add/remove, debounced quotes (sequence-guarded). Chart: braille sparkline
  from `history/pool.jsonl` + recent-trades list, 2s poll. Known fixed bugs:
  React-19 JSX namespace, ink `key.shift` (not `shiftTab`), multi-char digit
  input, stale-quote race (sequence guard).
- Preprod swap landing — **blocked by indexer-observable completion**: after
  the 05:06Z serve restart, two swap attempts died pre-prove with a bare
  rxjs `EmptyError: no elements in sequence` (`firstValueFrom` on
  `contractStateObservable` completing empty; 60-93s, no serve RPC). Root
  cause inside indexer-WS reconnect behavior; now surfaced as
  `AmmError READ_TIMEOUT` with context (api.ts `readContractState`, 30s
  cap). Mint proves the submit path end-to-end. Earlier swap failures in the
  same session: OOM-killed prover (RAM), then `1010 Custom 103` =
  `Invalid.Zswap` (stale wallet state pre-restart) + `1012` ban.
- Preprod full 12-step green: **parked at step 6** — the add-liquidity prove
  (76.7MB prover) OOM-kills the proof-server (2 occurrences: attempts 11 + 13,
  2026-10-19). Green path (steps 1-5) is stable.
- UI live wallet pass (renders + typechecks; browser mutation flows await a
  manual 1AM-extension pass).
- `PAUSED` policy/exit-code story (see mismatch above).

## Known failure modes (all hit in practice)

1. **Contract/artifact drift ("mismatched verifier keys").** Managed artifacts
   (`contract/managed/pool`) and the deployed instance must be built from the
   same `pool.compact`. After the Oct-13 commits (`42cdc44`, `9438aad`) any
   command against the Oct-10 preprod pool failed with
   `Following operations: faucet, are undefined or have mismatched verifier
   keys`. Fix: redeploy preprod from current artifacts (script comment in
   `preprod-deploy.mjs` says exactly this). Symptom can masquerade as a hang
   when combined with a wedged proof-server.
2. **Stale indexer → bogus dust spend time (localnet).** Declared dust-spend
   time falls back to the indexer's block timestamp
   (`RunningV1Variant.js` `currentTime ?? blockData.timestamp`, queried via
   `Sync.js blockData()` → local GraphQL `:8088`). After a chain restart the
   indexer container (data in container layer, not a volume) can serve the OLD
   chain tip; spends then fail `InvalidDustSpendProof`. Fix: `docker compose
   -f ~/.midnight/localnet/compose.yml up -d --no-deps --force-recreate indexer`
   and wait for tip lag < threshold.
3. **Phantom dust cache.** `~/.midnight/cache/undeployed/dust-*.json` can claim
   coins the indexer doesn't have (`registered:false` on `--no-cache` while the
   cache says owned). Fix: `mn dust register --wallet <w>` after moving the
   stale cache aside; restart the serve by explicit PID (never
   `pkill -f "mn serve"` — the pattern self-matches).
4. **Proof-server OOM — confirmed kernel OOM killer (2026-10-27).** A single
   localnet proof peaks ~1.5-1.6 GB RAM on a 7.85 GB host that had **no swap**.
   `journalctl --user` showed the proof-server cgroup killed **21× in 6 h**;
   dockerd logged `exitCode=137 manualRestart=false restartCount=18`. The
   irregular kill times track prove activity, not any operator action — an
   earlier "someone restarted it" hypothesis was wrong. Indexer
   `pool timed out` crashes are collateral. `docker inspect` shows
   `OOMKilled=false` after the restart policy recycles it — use
   `RestartCount` + RSS + the journal, not `OOMKilled`. A browser
   `TypeError: Failed to fetch` mid-prove is the connection-refused window of
   a recycle (CORS verified healthy). Remedy: a 2 GB swapfile so the spike
   pages out — setup block in `docs/runbook.md`; until it is live, check
   `free -m` before long E2E runs.
   **Preprod add-liquidity (2026-10-19):** the 76.7MB `addLiquidity.prover`
   kills the server at a variable 74-440 s into the prove, even with ~3.8 G
   available (swap 0) — allocation ceiling, not a timeout; no panic in
   `docker logs` (external kill). It has never completed on this host.
   Faucet/seed (19.5MB) prove green every run. Options (free RAM / measure the
   real peak / swap / hosted 1am `/prove` — CF 524s >~140 s) parked pending
   user decision.
5. **Duplicate serve.** Two `mn serve` on one port/wallet corrupted wallet
   caches and wedged requests. `~/.midnight/sync-infra/serve-loop.sh` now takes
   an `flock` on `serve-loop.lock` and writes `serve-loop.pid`; a second loop
   exits immediately. Preflight asserts exactly one listener + one loop.
6. **Decommissioned preprod endpoints.** Midnight-hosted preprod
   indexer/RPC went away 2026-10-09; everything must go through Blockfrost
   (`BLOCKFROST_PROJECT_ID` in env or gitignored repo-root `.env`).
   The legacy URLs still resolve but answer with a decommission notice.
   Blockfrost's GraphQL differs from the old indexer: latest block is
   `{block{height timestamp}}` — `offset` is a oneof input
   (`BlockOffset {hash|height}`), not an int.
7. **Stale env names.** Our code reads `AMM_PROOF_URL`; older scripts export
   `AMM_PROOF_SERVER` (ignored). The M8 harness predates the rename — launch it
   via `scripts/run-m8-preprod.sh`, which exports the correct names.
8. **Opaque submit failures.** serve's `submitTransaction` answers only
   `Transaction submission failed` — the raw `1010 Custom error: N` never
   reaches our stderr (polkadot client lives inside `mn serve`), and the
   harness/CLI err files won't contain it. Diagnostics: the balanced tx is
   saved at `/tmp/opencode/mn-tx-<stamp>-serve-balanced.hex`; resubmit it via
   `api.tx.midnight.sendMnTransaction` with a probe script **at the repo
   root** (bare `@polkadot/api` import fails from `/tmp`). Codes (node 1.0.x):
   170 stale DUST view, 182 TTL expired/too-far **or intent already exists**,
   193 intent already exists (= first submit landed → success), 196 DUST
   double-spend. Gotcha: probing a saved tx after its `ttl:` (in the segments
   dump in the step `.err`) has passed yields a spurious 182. `submitTx` now
   retries once via node RPC after 20 s and treats 182/193 on the resubmit as
   landed — proven live on attempt 13.
9. **Indexer observable completes empty (rxjs EmptyError).** After a serve
   restart, `contractStateObservable(…, {type:'latest'})` can complete
   without emitting — `firstValueFrom` then throws a bare
   `EmptyError: no elements in sequence` (hit twice on preprod swaps
   2026-10-20, pre-prove, 60-93s in, no serve RPC). Watch for it around
   restarts/sync. `poolState`/`isPaused` now route through
   `readContractState` (30s timeout → `AmmError('READ_TIMEOUT')` with
   context); raw `firstValueFrom` on that observable elsewhere (e.g.
   `state$` subscribers) is still exposed.

## Key commands

```bash
# Localnet (owner serve :9932, agent serve :9934) — README §Quick start
npx mn-amm --pool open quote AtoB 1000 --json
AMM_WALLET=devnet-main   npx mn-amm --pool open pause --execute   # owner
AMM_WALLET=mn-amm-agent  npx mn-amm --pool open faucet --execute  # agent

# Preprod (ALWAYS set serve URL)
export AMM_SERVE_URL=ws://127.0.0.1:9933 AMM_WALLET=mn-amm-agent \
       AMM_PROOF_URL=http://127.0.0.1:6300
./scripts/preflight.sh                    # exit 0 required (8 checks)
npx mn-amm --pool preprod-open --network-id preprod quote AtoB 1000 --json
./scripts/run-m8-preprod.sh               # background 12-step harness → logs/
npx mn-amm pools deploy preprod-open --network-id preprod --faucet-open --execute

# MCP smoke (localnet serve :9932 running)
AMM_SERVE_URL=ws://127.0.0.1:9932 AMM_WALLET=devnet-main npx mn-amm-mcp
```

## Infra map (outside the repo, `~/.midnight/`)

- `localnet/compose.yml` — local `node`, `indexer` (:8088), `proof-server`
  (:6300, host network, `--num-workers 1`).
- `sync-infra/` — preprod helpers: `serve-loop.sh` (locked; serve :9933 +
  bf-proxy :8546), `m8-preprod-e2e.sh` (12-step harness, `set -e`, stale env
  name), `bf-proxy.mjs`, logs (`serve9933.log`, `serve-status.log`,
  `balance.txt`). Contains a Blockfrost project id — never echo.
- `wallets/` — `devnet-main`, `mn-amm-agent`, `w2` (keyfiles; never print).
- Repo `.spike/` — `agent-seed-export.json`, `preprod-deploy-args.json`,
  `preprod-deploy.json` (gitignored; contains owner id/salt/keys).
- Repo `logs/` — timestamped run logs (gitignored).
