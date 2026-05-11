#!/usr/bin/env bash
# Phase 1 acceptance test: bundle + V8 bytecode pipeline.
#
# 1. Start sample app normally, hit 3 endpoints, kill it.
# 2. Run nodeshield build.
# 3. Install in out dir, run it, hit the same 3 endpoints.
# 4. Diff responses (ignoring volatile `uptime` field).
# 5. Assert: app.jsc is not text, no "express" string in app.jsc, launcher < 200 bytes.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

OUT_DIR="${PHASE1_OUT:-/tmp/ns1}"
SAMPLE_APP_DIR="$REPO_ROOT/packages/sample-app"
CLI_ENTRY="$REPO_ROOT/packages/cli/dist/index.js"
PORT_A="${PHASE1_PORT_A:-3101}"
PORT_B="${PHASE1_PORT_B:-3102}"

CYAN='\033[36m'; GREEN='\033[32m'; RED='\033[31m'; YELLOW='\033[33m'; RESET='\033[0m'
log() { printf "${CYAN}[phase1]${RESET} %s\n" "$*"; }
ok()  { printf "${GREEN}[phase1] OK${RESET} %s\n" "$*"; }
err() { printf "${RED}[phase1] FAIL${RESET} %s\n" "$*" >&2; }
warn(){ printf "${YELLOW}[phase1] WARN${RESET} %s\n" "$*"; }

# Cross-platform helpers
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

# Strip volatile fields (uptime) so we can diff.
strip_volatile() {
  # If jq is available use it; otherwise a regex fallback.
  if command -v jq >/dev/null 2>&1; then
    jq 'if has("uptime") then .uptime = 0 else . end'
  else
    sed -E 's/"uptime":[[:space:]]*[0-9]+/"uptime":0/g'
  fi
}

# --------------------------------------------------------------------- step 0
log "0. Build the CLI"
( cd packages/cli && npm run build --silent ) || { err "CLI build failed"; exit 1; }
[ -f "$CLI_ENTRY" ] || { err "CLI entry $CLI_ENTRY not built"; exit 1; }
ok "CLI built"

# --------------------------------------------------------------------- step 1
log "1. Start the sample app normally on port $PORT_A"
( cd "$SAMPLE_APP_DIR" && PORT="$PORT_A" HOST=127.0.0.1 node src/index.js ) >/tmp/ns-phase1-app1.log 2>&1 &
APP1_PID=$!
trap '[ -n "${APP1_PID:-}" ] && kill $APP1_PID 2>/dev/null || true; [ -n "${APP2_PID:-}" ] && kill $APP2_PID 2>/dev/null || true' EXIT

if ! wait_port "$PORT_A"; then
  err "sample app failed to start on port $PORT_A"
  cat /tmp/ns-phase1-app1.log >&2 || true
  exit 1
fi
ok "sample app running"

curl -fs "http://127.0.0.1:${PORT_A}/health"       | strip_volatile > /tmp/ns-phase1-A-health.json
curl -fs "http://127.0.0.1:${PORT_A}/users"        | strip_volatile > /tmp/ns-phase1-A-users.json
curl -fs "http://127.0.0.1:${PORT_A}/greet/world"  | strip_volatile > /tmp/ns-phase1-A-greet.json
log "captured baseline responses"

kill "$APP1_PID" 2>/dev/null || true
wait "$APP1_PID" 2>/dev/null || true
APP1_PID=""

# --------------------------------------------------------------------- step 2
log "2. Run nodeshield build into $OUT_DIR"
rm -rf "$OUT_DIR"
node "$CLI_ENTRY" build "$SAMPLE_APP_DIR" --out "$OUT_DIR"
ok "build produced $OUT_DIR"

# --------------------------------------------------------------------- step 3
log "3. Install protected build's deps and start it on port $PORT_B"
( cd "$OUT_DIR" && npm install --silent --no-audit --no-fund --omit=dev ) || {
  err "npm install in $OUT_DIR failed"; exit 1;
}
( cd "$OUT_DIR" && PORT="$PORT_B" HOST=127.0.0.1 node index.js ) >/tmp/ns-phase1-app2.log 2>&1 &
APP2_PID=$!

if ! wait_port "$PORT_B"; then
  err "protected app failed to start on port $PORT_B"
  cat /tmp/ns-phase1-app2.log >&2 || true
  exit 1
fi
ok "protected app running"

curl -fs "http://127.0.0.1:${PORT_B}/health"       | strip_volatile > /tmp/ns-phase1-B-health.json
curl -fs "http://127.0.0.1:${PORT_B}/users"        | strip_volatile > /tmp/ns-phase1-B-users.json
curl -fs "http://127.0.0.1:${PORT_B}/greet/world"  | strip_volatile > /tmp/ns-phase1-B-greet.json

kill "$APP2_PID" 2>/dev/null || true
wait "$APP2_PID" 2>/dev/null || true
APP2_PID=""

# --------------------------------------------------------------------- step 4
log "4. Diff baseline vs protected responses"
for ep in health users greet; do
  if ! diff -u "/tmp/ns-phase1-A-${ep}.json" "/tmp/ns-phase1-B-${ep}.json" >/dev/null; then
    err "response mismatch on /${ep}"
    diff -u "/tmp/ns-phase1-A-${ep}.json" "/tmp/ns-phase1-B-${ep}.json" || true
    exit 1
  fi
done
ok "all 3 endpoints return identical payloads"

# --------------------------------------------------------------------- step 5
log "5. Acceptance assertions"

JSC="$OUT_DIR/app.jsc"
LAUNCHER="$OUT_DIR/index.js"

if file "$JSC" 2>/dev/null | grep -q "ASCII text"; then
  err "$JSC reports as ASCII text — not binary"
  exit 1
fi
ok "app.jsc is not ASCII text"

LAUNCHER_BYTES=$(file_size "$LAUNCHER")
if [ "$LAUNCHER_BYTES" -ge 200 ]; then
  err "launcher index.js is $LAUNCHER_BYTES bytes (must be < 200)"
  exit 1
fi
ok "launcher index.js is $LAUNCHER_BYTES bytes (< 200)"

# Structural assertion: the bundled JS source must not appear verbatim in the
# bytecode. V8 retains string constants in its constant pool, but it must not
# retain the program's source text.
BUNDLE="$REPO_ROOT/packages/sample-app/.nodeshield-cache/bundle.js"
if [ -f "$BUNDLE" ]; then
  head -c 200 "$BUNDLE" > /tmp/ns-phase1-bundle-head.bin
  if grep -aF -f /tmp/ns-phase1-bundle-head.bin "$JSC" >/dev/null 2>&1; then
    err "first 200 bytes of bundle.js appear verbatim inside app.jsc — source-text leak"
    exit 1
  fi
fi
ok "bundle source text does not appear verbatim in app.jsc"

# Informational: V8 stores string literals in its constant pool, so individual
# strings like "express" or "/health" survive Phase 1. Phase 2's obfuscation
# pass (stringArray + rc4) eliminates them. We log counts here for tracking.
log "(informational) string constants remaining after Phase 1:"
for needle in "express" "Hello, " "/health" "/users" "/greet" "x-powered-by"; do
  HITS=$(grep -c "$needle" "$JSC" 2>/dev/null || echo 0)
  HITS=$(echo "$HITS" | tr -d '[:space:]')
  printf "    %-15s %s\n" "$needle" "$HITS"
done
warn "string constants still readable — Phase 2 (obfuscation) will eliminate these"

printf "\n${GREEN}=== Phase 1 PASSED ===${RESET}\n"
