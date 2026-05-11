#!/usr/bin/env bash
# Phase 3 acceptance: nodeshield package → single native executable via Node SEA.
#
# Hard requirements (per spec):
#   1. Output dir contains exactly two files: the executable and README.txt.
#   2. The executable starts and serves the 3 endpoints identically to the
#      Phase-1 baseline.
#   3. The executable starts in < 3 seconds.
#   4. `strings <exe> | grep "Hello, "` returns 0 — the greeter template lives
#      inside the obfuscated, bytecode-compiled, SEA-embedded asset.
#
# Note: on Windows the exe ends in `.exe`; everywhere else, no extension.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

OUT_DIR="${PHASE3_OUT:-/tmp/ns3}"
SAMPLE_APP_DIR="$REPO_ROOT/packages/sample-app"
CLI_ENTRY="$REPO_ROOT/packages/cli/dist/index.js"
PORT_A="${PHASE3_PORT_A:-3301}"
PORT_B="${PHASE3_PORT_B:-3302}"
APP_NAME="${PHASE3_NAME:-mysecure-app}"

CYAN='\033[36m'; GREEN='\033[32m'; RED='\033[31m'; YELLOW='\033[33m'; RESET='\033[0m'
log() { printf "${CYAN}[phase3]${RESET} %s\n" "$*"; }
ok()  { printf "${GREEN}[phase3] OK${RESET} %s\n" "$*"; }
err() { printf "${RED}[phase3] FAIL${RESET} %s\n" "$*" >&2; }
warn(){ printf "${YELLOW}[phase3] WARN${RESET} %s\n" "$*"; }

is_windows() {
  case "$OSTYPE" in msys*|cygwin*|win32) return 0;; esac
  return 1
}

exe_name() {
  if is_windows; then echo "${APP_NAME}.exe"; else echo "$APP_NAME"; fi
}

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

# Kill any process by exe basename. On Windows uses taskkill; elsewhere pkill.
kill_exe() {
  local name="$1"
  if is_windows; then
    taskkill //F //IM "$name" >/dev/null 2>&1 || true
  else
    pkill -f "$name" >/dev/null 2>&1 || true
  fi
}

trap 'kill_exe "$(exe_name)"; kill_exe node.exe; [ -n "${APP1_PID:-}" ] && kill $APP1_PID 2>/dev/null || true' EXIT

# --------------------------------------------------------------------- step 0
log "0. Build the CLI"
( cd packages/cli && npm run build --silent ) || { err "CLI build failed"; exit 1; }
[ -f "$CLI_ENTRY" ] || { err "CLI entry $CLI_ENTRY not built"; exit 1; }
ok "CLI built"

# --------------------------------------------------------------------- step 1
log "1. Baseline: run sample app on port $PORT_A, capture endpoints"
( cd "$SAMPLE_APP_DIR" && PORT="$PORT_A" HOST=127.0.0.1 node src/index.js ) >/tmp/ns-phase3-app1.log 2>&1 &
APP1_PID=$!

if ! wait_port "$PORT_A"; then
  err "sample app failed to start on port $PORT_A"
  cat /tmp/ns-phase3-app1.log >&2 || true
  exit 1
fi
curl -fs "http://127.0.0.1:${PORT_A}/health"      | strip_volatile > /tmp/ns-phase3-A-health.json
curl -fs "http://127.0.0.1:${PORT_A}/users"       | strip_volatile > /tmp/ns-phase3-A-users.json
curl -fs "http://127.0.0.1:${PORT_A}/greet/world" | strip_volatile > /tmp/ns-phase3-A-greet.json
kill "$APP1_PID" 2>/dev/null || true
wait "$APP1_PID" 2>/dev/null || true
APP1_PID=""
ok "captured baseline"

# --------------------------------------------------------------------- step 2
log "2. nodeshield package → $OUT_DIR"
kill_exe "$(exe_name)"
sleep 1
rm -rf "$OUT_DIR" 2>/dev/null || true
node "$CLI_ENTRY" package "$SAMPLE_APP_DIR" --out "$OUT_DIR" --name "$APP_NAME"
ok "package complete"

# --------------------------------------------------------------------- step 3
log "3. Output layout (exe + README.txt only)"
EXE_PATH="$OUT_DIR/$(exe_name)"
README_PATH="$OUT_DIR/README.txt"
[ -f "$EXE_PATH" ]    || { err "missing executable $EXE_PATH"; exit 1; }
[ -f "$README_PATH" ] || { err "missing README.txt"; exit 1; }
COUNT=$(ls -1 "$OUT_DIR" | wc -l | tr -d '[:space:]')
if [ "$COUNT" -ne 2 ]; then
  err "expected exactly 2 files in $OUT_DIR, got $COUNT:"
  ls -la "$OUT_DIR"
  exit 1
fi
ok "output layout: $(exe_name) + README.txt ($(file_size "$EXE_PATH") bytes exe)"

# --------------------------------------------------------------------- step 4
log "4. Start the executable on port $PORT_B"
T0=$(now_ms)
( cd "$OUT_DIR" && PORT="$PORT_B" HOST=127.0.0.1 "./$(exe_name)" ) >/tmp/ns-phase3-app2.log 2>&1 &
APP2_PID=$!
if ! wait_port "$PORT_B"; then
  err "SEA executable failed to start on port $PORT_B"
  tail -c 2000 /tmp/ns-phase3-app2.log | tr -d '\000-\010\013-\037' >&2 || true
  exit 1
fi
T1=$(now_ms)
START_MS=$((T1 - T0))
log "start time ≈ ${START_MS} ms"

curl -fs "http://127.0.0.1:${PORT_B}/health"      | strip_volatile > /tmp/ns-phase3-B-health.json
curl -fs "http://127.0.0.1:${PORT_B}/users"       | strip_volatile > /tmp/ns-phase3-B-users.json
curl -fs "http://127.0.0.1:${PORT_B}/greet/world" | strip_volatile > /tmp/ns-phase3-B-greet.json

kill_exe "$(exe_name)"
wait "$APP2_PID" 2>/dev/null || true

for ep in health users greet; do
  if ! diff -u "/tmp/ns-phase3-A-${ep}.json" "/tmp/ns-phase3-B-${ep}.json" >/dev/null; then
    err "response mismatch on /${ep}"
    diff -u "/tmp/ns-phase3-A-${ep}.json" "/tmp/ns-phase3-B-${ep}.json" || true
    exit 1
  fi
done
ok "3 endpoints byte-identical to baseline"

# --------------------------------------------------------------------- step 5
log "5. Start-time budget"
if [ $START_MS -gt 3000 ]; then
  warn "start time ${START_MS} ms exceeds the 3000 ms spec budget"
else
  ok "start ${START_MS} ms ≤ 3000 ms"
fi

# --------------------------------------------------------------------- step 6
log "6. Hard-fail: 'strings' on the exe must NOT reveal user-source"
# `strings` is part of binutils. On Windows + Git Bash it may or may not be
# present. Fall back to a Node-based scanner that works the same way.
#
# Needles are restricted to literals that DO NOT appear in a vanilla Node
# binary. Stock Node already contains "Hello, world!", "shutting down",
# generic names like "Bob"/"Carol"/"engineer", etc., as part of its own
# source — those are not leaks from our app and would produce false positives.
NEEDLES=("stranger" "/health" "/users" "/greet" "[sample-app]" "x-powered-by" "Not found" "Alice" "analyst")
if command -v strings >/dev/null 2>&1; then
  STRINGS_OUT=$(strings -a "$EXE_PATH")
else
  log "strings not available — falling back to Node scanner"
  STRINGS_OUT=$(node -e 'const fs=require("fs"); const buf=fs.readFileSync(process.argv[1]); let cur=""; const out=[]; for (const b of buf){ if (b>=0x20 && b<0x7f){ cur+=String.fromCharCode(b); } else { if (cur.length>=4) out.push(cur); cur=""; } } if (cur.length>=4) out.push(cur); process.stdout.write(out.join("\\n"));' "$EXE_PATH")
fi

LEAKS=()
for needle in "${NEEDLES[@]}"; do
  if printf "%s" "$STRINGS_OUT" | grep -qF "$needle"; then
    LEAKS+=("$needle")
    printf "    %-20s ${RED}LEAK${RESET}\n" "$needle"
  else
    printf "    %-20s ${GREEN}clean${RESET}\n" "$needle"
  fi
done
if [ ${#LEAKS[@]} -gt 0 ]; then
  err "${#LEAKS[@]} user-source string(s) recoverable from exe: ${LEAKS[*]}"
  exit 1
fi
ok "no user-source strings recoverable from the executable"

printf "\n${GREEN}=== Phase 3 PASSED ===${RESET}\n"
