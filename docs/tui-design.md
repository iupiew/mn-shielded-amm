# TUI design — `tui/` workspace (MVP)

Status: **draft for approval** (Phase 3 gate). Companion to `docs/HANDOFF.md`.

## Goal

A terminal UI for the shielded AMM that drives `api/` directly — same
providers, wallet, and prove path as the CLI — so the full green path
(pool state, quote, faucet/mint, swap) is demoable from a terminal with no
browser and no extension.

## Non-goals (this MVP)

- `add/remove-liquidity` circuits (76.7MB prover OOM — parked, HANDOFF
  failure mode 4); the keys exist but are not bound.
- `runner/` event stream (parked) — no events.jsonl; the TUI is a direct
  client, not a renderer.
- Localnet targets (later; the env contract supports it unchanged).
- Owner `pause/unpause` (owner key material lives outside the agent wallet).

## Stack

| Choice | Why |
|---|---|
| `ink` 8.0.0 **or** 7.1.1 + React | maintained (blessed-family unmaintained since 2022, Node-24 UNVERIFIED); **peer constraint found**: ink 8 needs react `>=19.3.0`, workspace has 19.2.7; ink 7.1.1 accepts `>=19.2.0` → ink 7 = zero dep changes, ink 8 = react bump to 19.3.1 (needs approval) |
| `tsc` build → `node dist/` | JSX needs a transform (Node type-stripping can't); `typescript` is already a workspace devDep — **no new build tool** |
| new runtime dep: `ink` only | `react`/`react-dom` come from the workspace; `@types/react*` already present |

New workspace `tui/` (package `mn-amm-tui`, bin `mn-amm-tui`), added to root
`package.json` workspaces. Entry `tui/src/index.tsx`, `tsconfig.json` with
`jsx: react-jsx`.

## Architecture

```
tui/src/
  index.tsx        entry: parse flags/env, mount <App/>, error screen
  app.tsx          layout: header / main pane / status line / footer
  connect.ts       pool registry + network resolution (mirrors cli.ts;
                   keeps cli/ a standalone single-file — dedup later if it
                   grows)
  api-hooks.ts     AmmApi wrapper: loadPool/loadBalance, runAction(label, fn)
                   with busy/elapsed, action log state
  panes/
    dashboard.tsx  reserves, price, LP supply, paused, contract id (redacted),
                   wallet NIGHT + coinA/coinB, tip/serve status
    swap.tsx       A→B/B→A direction, amount input, live quote, slippage,
                   confirm → swap --execute
    mint.tsx       faucet button + guard note (deployed faucet is open)
    activity.tsx   rolling log (label, ok/err, duration, txId redacted)
```

- **Providers**: reuse `createPreprodAmm`/node wiring exactly like the CLI —
  serve wallet (`AMM_WALLET`, preprod serve `:9933`), local prove
  (`AMM_PROOF_URL` → `:6300`), hosted balance-only (`AMM_BALANCE_SERVER`),
  Blockfrost via bf-proxy. Same env names as the CLI (`AMM_SERVE_URL`,
  `AMM_NETWORK_ID`, `AMM_CONTRACT`/pool flag); the TUI preprod invocation is
  the runbook's exported env line + `npx mn-amm-tui --pool preprod-open
  --network-id preprod`.
- **Reads**: pool state + balance on mount, `r` to refresh, 30 s auto-poll
  while Dashboard is focused. No view transactions (indexer/contract reads).
- **Mutations**: every write goes through `runAction` → busy spinner + elapsed
  counter → log entry; failures surface the raw code (`POLICY_DENIED`,
  `INTERNAL: …`) in the Activity pane and status line. Proves take ~1-2 min
  for the green circuits — spinner text mirrors the CLI's phase progress
  where the API exposes it.
- **Policy guard**: unchanged server-side; a denied action renders as an
  error entry (exit-code story stays in the CLI).

## Screen map / keys

```
┌ Midnight AMM · preprod · pool preprod-open · 763da12c… ─┐
│ [d]ashboard [s]wap [m]int [a]ctivity                    │  ← header/nav
│                                                        │
│  (pane content)                                        │
│                                                        │
├ status: serve ✓ · prove :6300 · tip 13s · busy: swap…  │  ← status line
└ q quit · tab switch · enter confirm · r refresh ───────┘  ← footer
```

| Key | Action |
|---|---|
| `d` `s` `m` `a` | switch pane (also Tab/Shift-Tab) |
| `←/→` | swap direction; `↑/↓` step amount ×10 |
| `digits` / typing | amount entry (swap) |
| `enter` | confirm current pane action |
| `r` | refresh pool + balance |
| `q` / Ctrl-C | quit |

Quit while an action is busy → confirm ("action in flight — quit anyway?").

## Verification plan (Phase 4)

1. `pnpm --filter mn-amm-tui run typecheck` + `pnpm --filter mn-amm-tui run build`.
2. Live against preprod green path: dashboard loads real reserves; quote
   matches CLI (`npx mn-amm … quote AtoB 1000 --json`); faucet proves and
   lands; swap proves and lands; activity + status lines accurate; quit
   clean. Capture terminal output (`script -qec`) to `logs/` as evidence.
3. Failure paths without breaking anything: `r` with serve down → status
   error not crash; over-cap swap under `AMM_POLICY_FILE` → POLICY_DENIED
   entry (if a test policy file is supplied).

## Open questions for approval

1. ink version: **7.1.1** (peer react 19.2.7 ✓, no dependency changes) vs
   **8.0.0** (current, needs react 19.2.7 → 19.3.1 bump in `ui/`).
2. Confirm scope: dashboard / swap / mint / activity only.
3. Package name `mn-amm-tui`, bin `mn-amm-tui` — OK?
