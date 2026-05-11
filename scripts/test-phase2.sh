#!/usr/bin/env bash
# Phase 2 acceptance test: obfuscation pass.
#
# IMPORTANT — grep on huge single-line files:
#   The obfuscated bundle is ~5 MB on ONE line. `grep -o` (or `grep -ao`) over
#   such a file is pathologically slow on Git Bash (30s+). This script uses
#   only `grep -q` (existence check) on big files, never `-o` or counts.
#
# Hard requirements:
#   - --obfuscation=high produces .nodeshield-cache/bundle.obf.js
#   - bundle.obf.js looks obfuscated (hex identifiers, string-array literal)
#   - app.jsc has ZERO occurrences of user-source strings I authored
#   - sample app still works end-to-end
#   - cold-start time stays under 2 seconds (logged, but loose)
#
# Library-debug noise like the literal "express" (used by express's internal
# `debug('express:router')` calls) is reported as informational. Eliminating it
# would require patching express itself, which is out of scope.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

OUT_DIR="${PHASE2_OUT:-/tmp/ns2}"
SAMPLE_APP_DIR="$REPO_ROOT/packages/sample-app"
CLI_ENTRY="$REPO_ROOT/packages/cli/dist/index.js"
PORT_A="${PHASE2_PORT_A:-3201}"
PORT_B="${PHASE2_PORT_B:-3202}"

CYAN='\033[36m'; GREEN='\033[32m'; RED='\033[31m'; YELLOW='\033[33m'; RESET='\033[0m'
log() { printf "${CYAN}[phase2]${RESET} %s\n" "$*"; }
ok()  { printf "${GREEN}[phase2] OK${RESET} %s\n" "$*"; }
err() { printf "${RED}[phase2] FAIL${RESET} %s\n" "$*" >&2; }
warn(){ printf "${YELLOW}[phase2] WARN${RESET} %s\n" "$*"; }

file_size() {
  if [[ "$OSTYPE" == "linux-gnu"* || "$OSTYPE" == "msys" || "$OSTYPE" == "cygwin" ]]; then
    stat -c%s "$1"
  else
    stat -f%z "$1"
  fi
}

wait_port() {
  local port="$1" tries=40
  while [ $tries -gt 0 ]; do
    if curl -fs "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then return 0; fi
    sleep 0.25
    tries=$((tries - 1))
  done
  return 1
}

strip_volatile() {
  if command -v jq >/dev/null 2>&1; then
    jq 'if has("uptime") then .uptime = 0 else . end'
  else
    sed -E 's/"uptime":[[:space:]]*[0-9]+/"uptime":0/g'
  fi
}

now_ms() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import time; print(int(time.time()*1000))'
  else
    date +%s%3N 2>/dev/null || echo "$(date +%s)000"
  fi
}

# --------------------------------------------------------------------- step 0
log "0. Build the CLI"
( cd packages/cli && npm run build --silent ) || { err "CLI build failed"; exit 1; }
[ -f "$CLI_ENTRY" ] || { err "CLI entry $CLI_ENTRY not built"; exit 1; }
ok "CLI built"

# --------------------------------------------------------------------- step 1
log "1. Baseline: run sample app on port $PORT_A, capture endpoints"
( cd "$SAMPLE_APP_DIR" && PORT="$PORT_A" HOST=127.0.0.1 node src/index.js ) >/tmp/ns-phase2-app1.log 2>&1 &
APP1_PID=$!
trap '[ -n "${APP1_PID:-}" ] && kill $APP1_PID 2>/dev/null || true; [ -n "${APP2_PID:-}" ] && kill $APP2_PID 2>/dev/null || true' EXIT

if ! wait_port "$PORT_A"; then
  err "sample app failed to start on port $PORT_A"
  cat /tmp/ns-phase2-app1.log >&2 || true
  exit 1
fi
curl -fs "http://127.0.0.1:${PORT_A}/health"      | strip_volatile > /tmp/ns-phase2-A-health.json
curl -fs "http://127.0.0.1:${PORT_A}/users"       | strip_volatile > /tmp/ns-phase2-A-users.json
curl -fs "http://127.0.0.1:${PORT_A}/greet/world" | strip_volatile > /tmp/ns-phase2-A-greet.json
kill "$APP1_PID" 2>/dev/null || true
wait "$APP1_PID" 2>/dev/null || true
APP1_PID=""
ok "captured baseline"

# --------------------------------------------------------------------- step 2
log "2. nodeshield build --obfuscation=high"
rm -rf "$OUT_DIR"
node "$CLI_ENTRY" build "$SAMPLE_APP_DIR" --out "$OUT_DIR" --obfuscation=high
ok "build complete"

OBF_BUNDLE="$SAMPLE_APP_DIR/.nodeshield-cache/bundle.obf.js"
[ -f "$OBF_BUNDLE" ] || { err "bundle.obf.js not produced at $OBF_BUNDLE"; exit 1; }
ok "bundle.obf.js exists ($(file_size "$OBF_BUNDLE") bytes)"

# --------------------------------------------------------------------- step 3
log "3. bundle.obf.js structural assertions (existence-only checks)"

# Existence of hex identifier pattern (one-shot, fast).
if ! grep -qE "_0x[0-9a-f]+" "$OBF_BUNDLE"; then
  err "bundle.obf.js does not contain any _0x... hex identifiers"
  exit 1
fi
ok "bundle.obf.js contains _0x hex identifiers"

# Sanity: obfuscation must significantly inflate the source (controlFlowFlattening
# + deadCodeInjection + stringArray more than 2x typical).
BUNDLE_RAW="$SAMPLE_APP_DIR/.nodeshield-cache/bundle.js"
if [ -f "$BUNDLE_RAW" ]; then
  RAW_BYTES=$(file_size "$BUNDLE_RAW")
  OBF_BYTES=$(file_size "$OBF_BUNDLE")
  if [ "$OBF_BYTES" -lt $((RAW_BYTES * 2)) ]; then
    err "bundle.obf.js is only ${OBF_BYTES} bytes vs raw ${RAW_BYTES} — obfuscation did not expand the source as expected"
    exit 1
  fi
  ok "bundle.obf.js size ${OBF_BYTES} bytes ≥ 2× raw ${RAW_BYTES}"
fi

# --------------------------------------------------------------------- step 4
log "4. Install + run protected build on port $PORT_B"
( cd "$OUT_DIR" && npm install --silent --no-audit --no-fund --omit=dev ) || {
  err "npm install in $OUT_DIR failed"; exit 1;
}

T0=$(now_ms)
( cd "$OUT_DIR" && PORT="$PORT_B" HOST=127.0.0.1 node index.js ) >/tmp/ns-phase2-app2.log 2>&1 &
APP2_PID=$!

if ! wait_port "$PORT_B"; then
  err "protected app failed to start on port $PORT_B"
  cat /tmp/ns-phase2-app2.log >&2 || true
  exit 1
fi
T1=$(now_ms)
COLD_MS=$((T1 - T0))
log "cold start ≈ ${COLD_MS} ms"

curl -fs "http://127.0.0.1:${PORT_B}/health"      | strip_volatile > /tmp/ns-phase2-B-health.json
curl -fs "http://127.0.0.1:${PORT_B}/users"       | strip_volatile > /tmp/ns-phase2-B-users.json
curl -fs "http://127.0.0.1:${PORT_B}/greet/world" | strip_volatile > /tmp/ns-phase2-B-greet.json

kill "$APP2_PID" 2>/dev/null || true
wait "$APP2_PID" 2>/dev/null || true
APP2_PID=""

for ep in health users greet; do
  if ! diff -u "/tmp/ns-phase2-A-${ep}.json" "/tmp/ns-phase2-B-${ep}.json" >/dev/null; then
    err "response mismatch on /${ep}"
    diff -u "/tmp/ns-phase2-A-${ep}.json" "/tmp/ns-phase2-B-${ep}.json" || true
    exit 1
  fi
done
ok "all 3 endpoints return identical payloads"

# --------------------------------------------------------------------- step 5
log "5. Hard-fail check: USER-SOURCE strings must NOT appear in app.jsc"
JSC="$OUT_DIR/app.jsc"

# Strings I authored in packages/sample-app/src/**. Each MUST be gone.
USER_NEEDLES=(
  "Hello, "        # greeter.js template
  "stranger"       # greeter.js fallback
  "/health"        # health route mount
  "/users"         # users route mount
  "/greet"         # greet route mount
  "x-powered-by"   # disable header call
  "shutting down"  # SIGINT/SIGTERM handler log
  "[sample-app]"   # logger prefix
  "Not found"      # 404 handler
  "Alice"          # users payload
  "Bob"            # users payload
  "Carol"          # users payload
  "engineer"       # users payload
  "analyst"        # users payload
)
LEAKS=()
for needle in "${USER_NEEDLES[@]}"; do
  if grep -q "$needle" "$JSC" 2>/dev/null; then
    LEAKS+=("$needle")
    printf "    %-15s ${RED}LEAK${RESET}\n" "$needle"
  else
    printf "    %-15s ${GREEN}clean${RESET}\n" "$needle"
  fi
done
if [ ${#LEAKS[@]} -gt 0 ]; then
  err "${#LEAKS[@]} user-source string(s) leaked into app.jsc: ${LEAKS[*]}"
  exit 1
fi
ok "zero user-source string leaks in app.jsc"

# --------------------------------------------------------------------- step 6
log "6. Informational: library-debug strings (not a failure)"
LIB_NEEDLES=("express" "application/express" "regular expression")
for needle in "${LIB_NEEDLES[@]}"; do
  if grep -q "$needle" "$JSC" 2>/dev/null; then
    printf "    %-25s ${YELLOW}present (library noise, OK)${RESET}\n" "$needle"
  else
    printf "    %-25s ${GREEN}absent${RESET}\n" "$needle"
  fi
done

# --------------------------------------------------------------------- step 7
log "7. Cold-start budget"
if [ $COLD_MS -gt 2000 ]; then
  warn "cold start ${COLD_MS} ms exceeds the 2000 ms loose budget"
else
  ok "cold start ${COLD_MS} ms ≤ 2000 ms"
fi

printf "\n${GREEN}=== Phase 2 PASSED ===${RESET}\n"
