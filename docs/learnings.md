# Engineering learnings

Hard-won, repo-specific lessons from building this AMM. Each entry is
something that actually bit us, with the fix that stuck.

## Compact toolchain

- **`compact compile` is the long pole: ~25 min for 7 circuits** (key
  generation dominates; docs say minutes, hardware says otherwise). Never
  interrupt a run — a killed compile leaves partial/empty files under
  `managed/pool/keys/` that only a full recompile repairs. Run it detached
  (`setsid … &`) and check liveness by PID, not `pgrep` (self-matches).
- **Recompiles are deterministic**: only the changed circuit's keys/zkir
  differ, so diffs stay reviewable. The committed `managed/` tree is the
  source of truth for deploys — CI never compiles Compact.
- **Constructor args need `disclose()` to become ledger state.** A private
  constructor parameter silently stays private; `_faucetOpen := disclose(flag)`
  was required for the deploy-time gate to be publicly readable.
- **OZ error strings are load-bearing**: `ZOwnablePK: caller is not the
  owner`, `Pausable: paused` — and runtime asserts surface with a
  `failed assert: ` prefix. Tests and CLI error-matching depend on the exact
  strings.

## Proving & the proof server

- **The compact SDK fans out `/check` + `/prove` per circuit in parallel.**
  On a 7 GB host with no swap that OOM-kills `proof-server` (kernel SIGKILL,
  exit 137). Diagnose with `docker events --filter container=proof-server`
  (look for `oom`) — `docker inspect` shows `OOMKilled=false` after the
  restart policy has already recycled the container.
- **Serialize through a FIFO proxy** (`~/.midnight/sync-infra/ps-queue.mjs`,
  `:6301 → :6300`) and point the CLI at it via `AMM_PROOF_URL`. Peak memory
  drops to one circuit at a time; swap/faucet/seed prove fine this way.
- **`addLiquidity`/`removeLiquidity` are the memory-hungry ones**: a single
  prove request carries ~76 MB of payload. It OOMs a serialized 7 GB box
  with ~2 GB free, but **succeeds with ~4 GB free** — both circuits settled
  on-chain 2026-10-15 (90,908 LP minted in; 44,000 A + 36,373 B back out)
  with the FIFO queue and no swap. Note the vitest suite never *proves*
  anything (next section) — a green 15/15 run exercises circuit logic only.
  Budget ≥4 GB free RAM for a liquidity demo; more (or swap) if you cannot
  serialize proves.
- A wedged `proof-server` between attempts surfaces client-side as
  `AbortError` or `socket hang up` — restart it and retry; these are not
  circuit errors.
- **The OOM killer, not a human, recycled the proof-server 21× in 6 h
  (2026-10-27).** `journalctl --user | grep 'killed by the OOM killer'` names
  the proof-server cgroup every time; dockerd logs
  `exitCode=137 manualRestart=false restartCount=18`. Kill times are
  irregular because they track prove activity — that is what makes them look
  like "someone restarted it". They were not. `systemd-oomd` is absent
  (direct kernel kills), and `docker inspect` reports `OOMKilled=false` once
  the restart policy has already recycled the container, so the journal is
  the source of truth.
- **A browser `TypeError: Failed to fetch` during "Proving & submitting
  swap…" is a recycle, not a network/contract bug.** Confirm with
  `curl -i -X OPTIONS http://127.0.0.1:6300/probe` (expect 200 +
  `access-control-allow-origin`) — a bare POST returns a readable 400, so
  CORS and reachability were healthy; the socket was simply refused for the
  seconds the container was down.
- **Swap is the structural fix, not "free RAM before every run".** A 2 GB
  swapfile lets the ~1.6 GB prove spike page out instead of being killed;
  2 GB (not 4 GB) is sized to leave ~1.7 GB disk free for proof temp files.
  `fallocate`+`mkswap`+`swapon`+an `/etc/fstab` line, all behind `sudo`.
  Verify with `free -m` showing a non-zero Swap row before an E2E run.
- **`pkill -f` self-matches.** A pattern that also appears in the shell's own
  command line kills the shell running it — use a bracketed regex
  (`chromiu[m]`) and keep the literal string out of `echo` text in the same
  command.

## Wallet & chain operations

- **Wallet coin cache survives chain resets that it shouldn't.** After
  `mn localnet up` on a recycled chain, stale coins from the previous
  deployment appear in `mn-amm balance` and coin selection fails with
  values that don't exist. Fix: `mn cache clear --network undeployed
  --wallet devnet-main`, then resync.
- **`mn localnet down` wipes chain *and* undeployed wallet cache**;
  `mn localnet stop` preserves state. Docker container pruning (e.g. after
  a disk-full incident) is effectively a `down`.
- **The node refuses to start with <512 MB free disk** — the failure looks
  like an unrelated ws hang. Check `df` first.
- **Owner model**: with default private state, `secretKey` = the shielded
  coin public key bytes and `ownerId = sha256(pk ‖ pk)` — derivable by
  anyone who knows your coin pk (documented in `docs/privacy.md`).
  `scripts/owner-args.mjs` derives it against a live `mn serve`.
- **Deploy-time flags beat runtime gates** for demo safety: the
  `faucetOpen` constructor flag makes "anyone can mint" an explicit,
  auditable property of the deployment rather than an operator promise.

## API/UI integration

- **1AM wallet connector**: preprod only (it rejects undeployed/local
  chains — verified in the spike), `apiVersion 4.x`, in-memory vault (no
  persistence across reloads). Browser→indexer CORS works in practice.
- **Ledger reads replaced view circuits**: reserves, colors, LP supply, and
  pause status are read from contract state (e.g. `_isPaused` at state
  index 4) — no proving, no tx inclusion wait. `get*` view circuits were
  deleted; don't reintroduce them.
- **The CLI imports the api via deep `dist/` paths** — any api edit needs
  `pnpm --filter mn-amm-api run build` before cli typecheck/tests see it.
- **The dashboard is preprod-only by design** (its own pool + wallet); it
  does not mirror the localnet used by CLI steps.

## Repo hygiene

- **Template leftovers removed**: the starter leaderboard contract shipped
  witnesses/types/exports/tests that the pool code kept using under
  leaderboard names. Removing them cleanly meant renaming the private-state
  helpers first (`createPoolPrivateState`), then deleting; the last
  `leaderboard-*` package names were retired in the 2026-10-15 rename
  (`mn-amm-contract`, `mn-amm-api`). The final template references in
  `.spike/template/` and `api/src/amm/in-memory-private-state-provider.ts`
  were removed in the 2026-11 cleanup.
- **Secrets scanning**: gitleaks (git + working tree) plus a history-wide
  BIP39-phrase scan across all blob paths × recent revs. Known local secrets
  (`.spike/*.json`, `.env`) are all gitignored; nothing leaked into history,
  so no rewrite was needed.
- **License metadata gap upstream**: `@midnight-ntwrk/ledger-v8`,
  `onchain-runtime-v3`, and `zkir-v2` publish without a `license` field
  (sources are Apache-2.0 in the Midnight monorepo). Worth reporting
  upstream; tracked in `docs/dependencies.md`.
- **CI can run the circuit tests**: vitest *executes* the circuits with the
  in-process testkit runtime — no proof server, no localnet, no network,
  and **no proof generation**: it verifies asserts, math, and state
  transitions. Keep them in CI; they caught real regressions cheaply.
  Real proving is what the on-chain E2E runs (and `AMM_PROOF_URL` traffic)
  exercise.
