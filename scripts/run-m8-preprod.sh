#!/usr/bin/env bash
# run-m8-preprod.sh — launch the M8 preprod E2E harness in the background with
# the proven split proving env (local prove + hosted balance) and a timestamped
# log under logs/.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p logs

TS="$(date -u +%Y%m%dT%H%M%SZ)"
LOG="logs/m8-preprod-$TS.log"

export AMM_SERVE_URL="${AMM_SERVE_URL:-ws://127.0.0.1:9933}"
export AMM_WALLET="${AMM_WALLET:-mn-amm-agent}"
# Proven 2026-10-18: prove LOCALLY (hosted /prove 524s after ~135s on the 19MB
# preprod faucet/swap keys), balance via HOSTED ProofStation (/balance-only is
# a sponsor feature the local proof-server 404s). api/src/amm/preprod.ts reads
# AMM_PROOF_SERVER (prove) and AMM_BALANCE_SERVER (sponsor) — NOT AMM_PROOF_URL.
export AMM_PROOF_SERVER="${AMM_PROOF_SERVER:-http://127.0.0.1:6300}"
export AMM_BALANCE_SERVER="${AMM_BALANCE_SERVER:-https://api-preprod.1am.xyz}"

echo "start=$TS"
echo "log=$LOG"
echo "env: AMM_SERVE_URL=$AMM_SERVE_URL AMM_WALLET=$AMM_WALLET AMM_PROOF_SERVER=$AMM_PROOF_SERVER AMM_BALANCE_SERVER=$AMM_BALANCE_SERVER"

nohup bash "$HOME/.midnight/sync-infra/m8-preprod-e2e.sh" >"$LOG" 2>&1 &
PID=$!
echo "pid=$PID"
printf '%s\n' "$LOG" > logs/m8-latest
printf '%s\n' "$PID" > logs/m8-latest.pid
printf '%s\n' "$TS" > logs/m8-latest.start
