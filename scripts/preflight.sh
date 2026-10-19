#!/usr/bin/env bash
# preflight.sh — environment checks before running the preprod E2E (Leg B).
#
# Checks (exit non-zero if any FAIL):
#   1. exactly one listener on the serve port, one serve-loop instance, lock held
#   2. proof-server healthy on AMM_PROOF_URL
#   3. preprod indexer chain tip lag within threshold
#   4. wallet balance available (synced) and non-zero
#   5. dust registered and dust balance > 0
#   6. no duplicate opencode sessions
#
# Never prints addresses, keys, or seeds. Override via env:
#   AMM_PREFLIGHT_PORT (9933), AMM_PROOF_URL, AMM_WALLET, AMM_NETWORK (preprod),
#   AMM_PREFLIGHT_LAG_S (120), AMM_PREFLIGHT_INDEXER (public preprod graphql)
set -u

PORT="${AMM_PREFLIGHT_PORT:-9933}"
PROOF_URL="${AMM_PROOF_URL:-http://127.0.0.1:6300}"
WALLET="${AMM_WALLET:-mn-amm-agent}"
NETWORK="${AMM_NETWORK:-preprod}"
LAG_THRESHOLD_S="${AMM_PREFLIGHT_LAG_S:-120}"
BALANCE_TIMEOUT_S="${AMM_PREFLIGHT_TIMEOUT:-150}"

FAILS=0
ok()   { printf 'ok    %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; FAILS=$((FAILS + 1)); }
warn() { printf 'warn  %s\n' "$*"; }

MN_BIN="$(command -v mn || true)"
if [ -z "$MN_BIN" ]; then
  for cand in "$HOME"/.local/share/fnm/node-versions/*/installation/bin/mn; do
    [ -x "$cand" ] && MN_BIN="$cand" && break
  done
fi
[ -n "$MN_BIN" ] && ok "mn binary: ${MN_BIN##*/}" || fail "mn binary not found on PATH"

# --- 1. exactly one serve on the port, one serve-loop, lock consistent --------
listener_lines="$(ss -ltnp 2>/dev/null | grep -c "127.0.0.1:$PORT " || true)"
if [ "$listener_lines" -eq 1 ]; then
  owner_pid="$(ss -ltnp 2>/dev/null | grep "127.0.0.1:$PORT " | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)"
  ok "single listener on 127.0.0.1:$PORT (pid $owner_pid)"
else
  fail "expected exactly 1 listener on 127.0.0.1:$PORT, found $listener_lines"
fi

loop_count="$(pgrep -c -f '[s]erve-loop\.sh' || true)"
if [ "${loop_count:-0}" -le 1 ]; then
  ok "serve-loop instances: ${loop_count:-0}"
else
  fail "duplicate serve-loop instances: $loop_count"
fi

LOCK="$HOME/.midnight/sync-infra/serve-loop.lock"
if [ -f "$LOCK" ] && [ "${loop_count:-0}" -eq 1 ]; then
  if ( flock -n 9 ) 9>>"$LOCK"; then
    # lock free but a loop exists => loop does not hold the lock (stale/unhardened)
    warn "serve-loop lock file exists but is not held (loop started before hardening?)"
  else
    ok "serve-loop lock held"
  fi
elif [ "${loop_count:-0}" -eq 0 ]; then
  warn "no serve-loop running (serve may be manually managed)"
fi

# --- 2. proof-server healthy --------------------------------------------------
code="$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$PROOF_URL/" || printf '000')"
if [ "$code" = "200" ]; then
  ok "proof-server $PROOF_URL → 200"
else
  fail "proof-server $PROOF_URL → HTTP $code"
fi

# --- 3. indexer tip lag -------------------------------------------------------
# Mirror api/src/amm/preprod.ts: BLOCKFROST_PROJECT_ID (env, else repo-root
# .env) ⇒ Blockfrost; otherwise the legacy hosted endpoint (decommissioned
# 2026-10-09 — its error message is the expected failure mode without the key).
# The URL may embed the project id: never print it.
if [ -n "${AMM_PREFLIGHT_INDEXER:-}" ]; then
  INDEXER_GQL="$AMM_PREFLIGHT_INDEXER"
  INDEXER_HOST="custom AMM_PREFLIGHT_INDEXER"
elif [ -n "${BLOCKFROST_PROJECT_ID:-}" ]; then
  INDEXER_GQL="https://midnight-preprod.blockfrost.io/api/v0?project_id=${BLOCKFROST_PROJECT_ID}"
  INDEXER_HOST="midnight-preprod.blockfrost.io"
elif [ -f .env ] && grep -q '^BLOCKFROST_PROJECT_ID=' .env 2>/dev/null; then
  BF_KEY="$(grep -m1 '^BLOCKFROST_PROJECT_ID=' .env | cut -d= -f2- | tr -d '"'"'"' \r')"
  INDEXER_GQL="https://midnight-preprod.blockfrost.io/api/v0?project_id=${BF_KEY}"
  INDEXER_HOST="midnight-preprod.blockfrost.io"
else
  INDEXER_GQL="https://indexer.preprod.midnight.network/api/v4/graphql"
  INDEXER_HOST="indexer.preprod.midnight.network (legacy, decommissioned 2026-10-09)"
fi

ts_json="$(curl -s -m 10 -H 'content-type: application/json' \
  -d '{"query":"{block{height timestamp}}"}' "$INDEXER_GQL" || true)"
tip_info="$(printf '%s' "$ts_json" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const b=JSON.parse(d)?.data?.block;if(!b?.timestamp){console.log("ERR:"+JSON.stringify(d).slice(0,120));return}console.log(Math.floor(Number(b.timestamp)/1000)+" "+b.height)}catch(e){console.log("ERR:parse")}})' 2>/dev/null)"
tip_ts="${tip_info%% *}"
tip_height="${tip_info##* }"
now="$(date -u +%s)"
case "$tip_ts" in
  ''|ERR*|*[!0-9]*) fail "indexer tip query failed via ${INDEXER_HOST} (${tip_info:-no response})" ;;
  *)
    lag=$((now - tip_ts))
    if [ "$lag" -le "$LAG_THRESHOLD_S" ] && [ "$lag" -ge -30 ]; then
      ok "indexer tip lag ${lag}s, height ${tip_height} (threshold ${LAG_THRESHOLD_S}s) via ${INDEXER_HOST}"
    else
      fail "indexer tip lag ${lag}s exceeds threshold ${LAG_THRESHOLD_S}s (STALE INDEXER — see docs/runbook.md)"
    fi ;;
esac

# --- 4. wallet balance (synced, non-zero) -------------------------------------
TMP_BAL="$(mktemp)"; TMP_DUST="$(mktemp)"; TMP_ERR="$(mktemp)"
trap 'rm -f "$TMP_BAL" "$TMP_DUST" "$TMP_ERR"' EXIT
timeout "$BALANCE_TIMEOUT_S" "$MN_BIN" balance --network "$NETWORK" --wallet "$WALLET" --shielded >"$TMP_BAL" 2>"$TMP_ERR"
bal_rc=$?
if [ "$bal_rc" -eq 124 ]; then
  fail "wallet balance check timed out after ${BALANCE_TIMEOUT_S}s (serve syncing or wedged?)"
else
  night="$(grep -E '^NIGHT=' "$TMP_BAL" | sed -n 's/^NIGHT=//p' | head -1)"
  if [ -n "$night" ] && [ "$night" -gt 0 ] 2>/dev/null; then
    ok "wallet synced, NIGHT > 0 (value redacted)"
  else
    err_tail="$(sed 's/\x1b\[[0-9;]*m//g; s/[0-9a-fA-F]\{32,\}/<hex>/g' "$TMP_ERR" | grep -vE '^\s*$' | tail -2 | tr '\n' ' ')"
    fail "wallet balance unavailable or zero (rc=$bal_rc): ${err_tail:0:200}"
  fi
fi

# --- 5. dust registered and sufficient ----------------------------------------
timeout "$BALANCE_TIMEOUT_S" "$MN_BIN" dust status --no-cache --network "$NETWORK" --wallet "$WALLET" >"$TMP_DUST" 2>/dev/null
dust_rc=$?
if [ "$dust_rc" -eq 124 ]; then
  fail "dust status timed out after ${BALANCE_TIMEOUT_S}s"
else
  registered="$(sed 's/\x1b\[[0-9;]*m//g' "$TMP_DUST" | sed -n 's/^registered=//p' | head -1)"
  dust="$(sed 's/\x1b\[[0-9;]*m//g' "$TMP_DUST" | sed -n 's/^dust=//p' | head -1)"
  if [ "$registered" = "yes" ] && [ -n "$dust" ] && node -e "process.exit(BigInt('${dust:-0}')>0n?0:1)" 2>/dev/null; then
    ok "dust registered, dust balance > 0 (value redacted)"
  else
    fail "dust not registered or empty (registered=${registered:-?}; run: mn dust register --wallet $WALLET)"
  fi
fi

# --- 6. no duplicate opencode sessions ----------------------------------------
oc_count="$(pgrep -c -x opencode || true)"
if [ "${oc_count:-0}" -le 1 ]; then
  ok "opencode sessions: ${oc_count:-0}"
else
  fail "duplicate opencode sessions: $oc_count"
fi

echo "----"
if [ "$FAILS" -eq 0 ]; then
  echo "PREFLIGHT PASS"
  exit 0
fi
echo "PREFLIGHT FAIL ($FAILS failing check(s))"
exit 1
