# Runbook — operational procedures (exercised 2026-10-18/19)

Companion to `docs/HANDOFF.md` (orientation) — this file is the how-to for
recovery and recurring ops. Redact addresses/keys when pasting output anywhere.

## Preflight (before any preprod E2E run)

```bash
./scripts/preflight.sh        # exit 0 required; 8 checks, ~1-3 min
```

Checks: single listener on `:9933` + single `serve-loop` holding its
`flock` (`~/.midnight/sync-infra/serve-loop.lock`), proof-server `200` on
`:6300`, preprod tip lag < 120 s (via Blockfrost when `.env` has the key),
wallet synced with NIGHT > 0, dust registered with balance > 0, no duplicate
opencode sessions. Transient failures right after a serve restart are known —
re-run once; two identical failures = stop and diagnose.

## Stale indexer → `InvalidDustSpendProof` (localnet)

Cause: the local indexer container stores its chain data in the container
layer (no volume). After a chain restart it can keep serving the OLD tip;
declared dust-spend times fall back to the indexer's block timestamp, so
spends fail proof validation against the new chain.

1. Confirm: `curl -s -H 'content-type: application/json' -d
   '{"query":"{block{height timestamp}}"}' http://127.0.0.1:8088/api/v4/graphql`
   — compare `timestamp` (ms) with `date +%s000`. Old-chain epoch ≈ 1792196058000
   (2026-10-17T00:14Z) is the known bad tip.
2. Recreate and wait: `docker compose -f ~/.midnight/localnet/compose.yml up
   -d --no-deps --force-recreate indexer`, then poll the query until lag
   < 60 s.

## Phantom dust cache

Symptom: `mn dust status --no-cache` reports `registered=no` /
`registered_utxos=0` while the serve happily spends from "owned" coins, or
spends fail with invalid indices.

```bash
mn dust status --no-cache --network <net> --wallet <w>     # ground truth
mv ~/.midnight/cache/undeployed/dust-<id>-*.json /tmp/     # park stale caches
kill <serve master pid> && kill <serve worker pid>         # explicit PIDs only
# restart the serve (serve-loop respawns; or start manually), then:
mn dust register --network <net> --wallet <w>
```

Never `pkill -f "mn serve --port …"` — the pattern matches the caller's own
command line and has killed the operator's shell tooling.

## Proof-server OOM / wedged proving (localnet)

- Budget: one proof ≈ 1.5-1.6 GB peak; host is 7.85 GB RAM. Compose already
  runs `midnight-proof-server --num-workers 1` — do not raise concurrency on
  this host. Check `free -m` before launching long E2E runs; kill stray heavy
  processes only with user approval.
- **Confirmed root cause (2026-10-27): the kernel OOM killer, not a manual
  restart.** `journalctl --user | grep 'killed by the OOM killer'` recorded
  **21 kills in 6 h, all on the proof-server** cgroup; dockerd logged
  `restarting container … exitCode=137 manualRestart=false restartCount=18
  restartPolicy={unless-stopped}`. Timeline (UTC):
  03:00,03:16,03:21,03:23,03:28,03:30,03:34,03:36,03:39,04:08,04:13,04:16,04:18,04:20,04:22.
  Indexer restarts (`index_wallets_task failed: pool timed out`) are
  collateral from the same thrash. `systemd-oomd` is **not** installed —
  these are direct kernel kills. A browser `TypeError: Failed to fetch`
  during "Proving & submitting swap…" is the connection-refused window of a
  recycle, not a CORS or contract bug (OPTIONS `/prove` → 200 with
  `access-control-allow-origin`; POST `{}` → 400 with a readable body).
- **Remedy: 2 GB swapfile** so the ~1.6 GB prove spike can page out instead
  of being OOM-killed. Needs root; the block below is paste-into-your-own-
  terminal (an agent shell has no password TTY):
  `sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab && swapon --show && df -h / | tail -1`
  2 GB (not 4 GB) is deliberate: it leaves ~1.7 GB disk free, and proofs need
  temp space. Verify with `free -m | sed -n 3p` showing a non-zero Swap row.
  Reclaim first if disk is tight — `sudo journalctl --vacuum-size=150M`,
  `sudo apt clean`, and unused dev caches (`~/.cache/pnpm`, `~/.npm/_npx`)
  recovered ~3 GB here.
- Symptom: RPC timeouts mid-prove, `docker inspect proof-server` shows a
  climbing `RestartCount`, RSS at multi-GB with `pcpu` ~0.
- Recovery: `docker restart proof-server` — state is transient, no data loss.
  In-flight proofs fail with connection errors; re-run the failed step.
- Note: after a restart-policy recycle, `State.OOMKilled` reads `false` — use
  `RestartCount` + RSS history, not `OOMKilled`, to confirm OOM.
- **Preprod add-liquidity (2026-10-19):** the 76.7MB `addLiquidity.prover`
  crashes the server at a variable 74-440 s into the prove (attempts at
  294-400 s on attempt 13, 358-440 s on attempt 11) even with ~3.8 G available
  and swap 0 — it has never completed on this host. Small circuits
  (faucet/seed, 19.5MB) are green every run. `withProveRetry` exhausts its
  3 attempts with `FetchError: socket hang up`. Do NOT re-run the harness
  hoping for a different outcome (twice-same-cause rule) — the fix options
  (free RAM, measure the real peak with an instrumented prove, add swap,
  or a hosted 1am `/prove` without the CF ~140 s 524 cap) are parked.

## Duplicate serve / duplicate serve-loop

Symptom: `EADDRINUSE` in `serve9933.log`, two `mn serve` pairs, corrupted
wallet caches, requests that connect but never get answered.

Prevention (now automated): `serve-loop.sh` takes `flock -n` on
`~/.midnight/sync-infra/serve-loop.lock`, writes `serve-loop.pid`, and exits
if another loop holds the lock. Preflight asserts one listener + one loop.

Manual recovery: list matches with `ss -ltnp | grep 9933` and `pgrep -af
'serve --port 9933'`; kill the extra pair by explicit PID, keep the loop-managed
one, then re-run preflight.

## Preprod: contract/artifact drift ("mismatched verifier keys")

Symptom: every command against a deployed preprod pool fails
`INTERNAL: Following operations: <circuit>, are undefined or have mismatched
verifier keys for contract state …` (can also look like a hang when combined
with a wedged proof-server).

Cause: the deployed instance and `contract/managed/pool` were built from
different `pool.compact` sources (e.g. the 2026-10-13 faucet-gate/pause
changes after the 2026-10-10 deploy). The SDK checks every verifier key at
load time, so nothing works — not even `quote`.

Recovery (user-gated; creates a new contract id):

```bash
cp pools.json /tmp/opencode/pools.json.bak-$(date -u +%Y%m%dT%H%M%SZ)
cp .spike/preprod-deploy.json /tmp/opencode/              # backup deploy state
npx mn-amm pools deploy preprod-open --network-id preprod --faucet-open --execute
# registry entry is overwritten by name; then:
#   - update DEFAULT_PREPROD_CONTRACT (api/src/amm/preprod.ts)
#   - update README "Current pool" + ui/src/lib/config.ts + ui/public/pools.json
#   - re-run preflight + quote, then the E2E harness (re-seed from scratch)
```

**Rule:** any `pool.compact` or managed-artifact change ⇒ redeploy preprod
before touching it again.

## Preprod endpoints (Blockfrost)

Midnight-hosted preprod indexer/RPC were decommissioned 2026-10-09. Code and
preflight resolve Blockfrost from `BLOCKFROST_PROJECT_ID` (env or gitignored
repo-root `.env`). GraphQL differences vs the old indexer: latest block is
`{block{height timestamp}}`; `offset` is a oneof input (`{hash}` | `{height}`),
not an int. The legacy URLs still answer — with a decommission notice.

## Diagnosing a preprod submit rejection (raw error codes)

serve hides the node's `1010 Custom error: N` (see HANDOFF failure mode 8).
To get the raw code for a failed step:

1. Read the declared TTL first: `grep -nE "segments|ttl:" ~/.midnight/sync-infra/e2e-<step>.err`
   — if the probe runs after `ttl:` has passed, the resubmit answers a
   spurious 182; the original failure was something else.
2. Resubmit the saved balanced tx from a probe script **at the repo root**
   (bare `@polkadot/api` import fails elsewhere): connect
   `wss://rpc.preprod.midnight.network`, `api.tx.midnight.sendMnTransaction(<hex>)`,
   print the error. Delete the probe file afterwards — never commit it.
3. Decode: 170 = stale DUST view (restart serve, rebuild, resubmit);
   182 = TTL expired/too-far or intent exists; 193 = intent already landed →
   treat as success; 196 = DUST double-spend. Full table:
   `docs.midnight.network` → Nodes → Error codes + the 1010 runbook.

The API already retries once: `submitTx` failure → 20 s wait → node-RPC
resubmit, treating 182/193 on the resubmit as landed (proven attempt 13).

## Preprod live demo (the user path — UI + TUI + agents)

The demo stack: hosted sponsor `/balance` + local proof server + local serve
(one `mn.amm` pool contract is live). Everything binds `AMM_HISTORY_DIR` so
one shared dir feeds CLI, TUI and the UI.

```bash
# Infra must be up (preflight covers it): serve :9933 · proof :6300 · bf-proxy :8546
export AMM_PROOF_SERVER=http://127.0.0.1:6300   # local proof (hosted 524s on big proves)
export AMM_BALANCE_SERVER=https://api-preprod.1am.xyz   # sponsor /balance only
export AMM_SERVE_URL=ws://127.0.0.1:9933        # explicit: CLI defaults to :9932 (localnet owner)
export AMM_WALLET=mn-amm-agent                  # 5000 NIGHT agent wallet
export AMM_HISTORY_DIR=history/preprod          # shared journal dir (UI/TUI/CLI/agents)
export AMM_NETWORK=preprod                      # CLI default is localnet — pin it

# 1) read the market (first pool-state call: keys + wallet sync ≈1-3.5 min; quote instant)
node cli/src/cli.ts pool-state --json           # tokenA/tokenB tickers from tokens.json
node cli/src/cli.ts quote AtoB 1000 --json
node cli/src/cli.ts balance --json              # (AMM_NETWORK pins network for all three)

# 2) swap for real (~1-5 min: pre-prove + pre-balance + serve submit)
node cli/src/cli.ts swap AtoB 1000 --execute --json

# 3) price sampling: fastest via the TUI (sampler + trade journal built in)
AMM_HISTORY_DIR=history/preprod node tui/dist/index.js   # leave open — it samples every 10s

# 4) watch-only UI against the same dir (agent sessions also append here)
AMM_HISTORY_DIR=history/preprod pnpm --filter mn-amm-ui run dev   # :3000, watch mode

# 5) or generate motion from a named agent session (mm/mr trades every tick when off-peg)
node cli/src/cli.ts agent run --network preprod --strategy mm --id alice --name Alice --ticks 4 --tick-ms 20000
```

Chart signals: `history/preprod/pool.jsonl` drives the price line/candles
(colors are stamped onto samples in run 2+), `agents/*.jsonl` the trade
journal (`trade.jsonl`-style swaps → entry/exit markers, `run-meta.json` +
`agents/results.jsonl` the agent cards). Swaps through the UI use the
browser wallet's own local vault; the CLI/TUI/agents share the serve wallet
`mn-amm-agent` and its shielded cache (`AMM_WALLET`), while the hosted
sponsor only /balance-reads.

Expect 1-5 min per on-chain op and occasional "intent rejected → temporarily
banned" bursts: stale pending intents (TTL) + ~1h submit-hash bans. The
dust-guard auto-restarts serve; wait it out or bump intent age before
retrying (§ submit rejection below).

## Running the 12-step preprod harness (Leg B)

```bash
./scripts/preflight.sh && npx mn-amm --pool preprod-open --network-id preprod quote AtoB 1000 --json
./scripts/run-m8-preprod.sh        # background; log in logs/m8-preprod-<ts>.log
tail -f logs/m8-preprod-*.log      # poll; success marker = ALLDONE
```

The wrapper exports `AMM_PROOF_URL` (the harness still sets the stale
`AMM_PROOF_SERVER` name, which our code ignores). Step outputs land in
`~/.midnight/sync-infra/e2e-*.json`; verify by mtime (older files are from
previous attempts — a 0-byte file is a failed step, `set -e` aborts the rest).
Steps 2-7 take minutes each (real proving).

**Status 2026-10-19 (attempt 13): steps 1-5 green, parked at step 6**
(add-liquidity prove OOM — see Proof-server section above). The full-green
run is parked by user decision; the green path (state, faucet, seed, swap)
is what the UI/TUI MVP demos. Step 3 legitimately answers `ALREADY_SEEDED`
(pool is seeded; harness tolerates it and references
`e2e-attempt11/e2e-seed.json`). `pool-state` init (keys + wallet sync) takes
~1-3.5 min — no step timeout, just slow.

## Wallet ops (localnet + preprod)

```bash
mn airdrop 1000 --wallet <w> --network <net>        # localnet/testnet faucet
mn dust register --network <net> --wallet <w>       # after every airdrop/chain reset
mn balance --network preprod --wallet <w> --shielded
```

Localnet serves: owner `ws://127.0.0.1:9932` (`devnet-main`), agent
`ws://127.0.0.1:9934` (`mn-amm-agent`); preprod agent serve `:9933`. Always set
`AMM_SERVE_URL` for preprod — the CLI defaults to `:9932`.
