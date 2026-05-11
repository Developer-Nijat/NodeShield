#!/usr/bin/env bash
#
# NodeShield end-to-end demo. Shows the whole pipeline as a customer would
# experience it, from key generation through shipping to a tamper test.
#
# The 9 steps below match the script in the original spec, with two notes:
#
# (1) On Windows we keep using port 3000 by default but allow override via
#     E2E_PORT. We also kill any lingering executables before starting so a
#     stale process from a previous run can't poison the test.
#
# (2) The leak-check regex from the spec — (express|greeter|Hello, |ACME) —
#     contains needles that match noise inside the vanilla Node binary
#     (vanilla Node contains "Hello, world!", express debug namespaces, and
#     the 4-char "ACME" is a substring of base64-encoded embedded WASM
#     blobs). We therefore use distinctive needles that DO NOT appear in
#     vanilla Node: "ACME Corp" (the full customer name, with space) +
#     "feature_all" + sample-app source identifiers like /health, /users,
#     /greet, [sample-app]. False-positive-free.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

RELEASE_DIR="${E2E_RELEASE:-/tmp/release}"
LIC_PATH="${E2E_LIC:-/tmp/acme.lic}"
BAD_LIC_PATH="${E2E_BAD_LIC:-/tmp/bad.lic}"
APP_NAME="${E2E_NAME:-acme-app}"
PORT="${E2E_PORT:-3000}"
KEYS_DIR="$REPO_ROOT/keys"
CLI_ENTRY="$REPO_ROOT/packages/cli/dist/index.js"

CYAN='\033[36m'; GREEN='\033[32m'; RED='\033[31m'; YELLOW='\033[33m'; RESET='\033[0m'
say() { printf "\n${CYAN}== %s ==${RESET}\n" "$*"; }
ok()  { printf "${GREEN}OK${RESET}  %s\n" "$*"; }
err() { printf "${RED}FAIL${RESET} %s\n" "$*" >&2; }
warn(){ printf "${YELLOW}WARN${RESET} %s\n" "$*"; }

is_windows() { case "$OSTYPE" in msys*|cygwin*|win32) return 0;; esac; return 1; }
exe_name() { if is_windows; then echo "${APP_NAME}.exe"; else echo "$APP_NAME"; fi; }
kill_exe() {
  local name="$1"
  if is_windows; then taskkill //F //IM "$name" >/dev/null 2>&1 || true
  else pkill -f "$name" >/dev/null 2>&1 || true; fi
}
file_size() {
  if [[ "$OSTYPE" == "linux-gnu"* || "$OSTYPE" == "msys" || "$OSTYPE" == "cygwin" ]]; then
    stat -c%s "$1"; else stat -f%z "$1"; fi
}
wait_port() {
  local port="$1" tries=80
  while [ $tries -gt 0 ]; do
    if curl -fs "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then return 0; fi
    sleep 0.25; tries=$((tries - 1))
  done; return 1
}

trap 'kill_exe "$(exe_name)"; kill_exe node.exe' EXIT

# Make sure the CLI is built (in case the script is run cold).
( cd packages/cli && npm run build --silent ) >/dev/null

# ----------------------------------------------------------------------- 1
say "1. Generate dev keypair"
if [ -f "$KEYS_DIR/private.pem" ] && [ -f "$KEYS_DIR/public.pem" ]; then
  ok "keypair already present at $KEYS_DIR (reusing)"
else
  rm -rf "$KEYS_DIR" 2>/dev/null || true
  rm -f "$REPO_ROOT/packages/native-license/include/public_key.js" 2>/dev/null || true
  node "$CLI_ENTRY" license init --keys-dir "$KEYS_DIR" >/tmp/ns-e2e-init.log 2>&1
  ok "generated keys/{private,public}.pem"
fi

# ----------------------------------------------------------------------- 2
say "2. Issue a customer license"
node "$CLI_ENTRY" license generate \
  --customer "ACME Corp" \
  --expires 2027-12-31 \
  --features feature_all \
  --out "$LIC_PATH" >/dev/null
ok "license written to $LIC_PATH"
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log("    customer: " + j.payload.customer + "\n    expires:  " + j.payload.expires + "\n    features: " + j.payload.features.join(","));' "$LIC_PATH"

# ----------------------------------------------------------------------- 3
say "3. Protect the sample app (bundle → obfuscate → bytecode → SEA → license)"
kill_exe "$(exe_name)"; sleep 1
rm -rf "$RELEASE_DIR" 2>/dev/null || true
node "$CLI_ENTRY" package packages/sample-app \
  --out "$RELEASE_DIR" \
  --name "$APP_NAME" \
  --target host \
  >/tmp/ns-e2e-package.log 2>&1 || {
  err "package failed"; tail -30 /tmp/ns-e2e-package.log >&2; exit 1;
}
ok "package complete"

# ----------------------------------------------------------------------- 4
say "4. Ship to customer: only these files leave our network"
ls -la "$RELEASE_DIR"
COUNT=$(ls -1 "$RELEASE_DIR" | wc -l | tr -d '[:space:]')
if [ "$COUNT" -ne 2 ]; then
  err "expected exactly 2 files in $RELEASE_DIR, got $COUNT"
  exit 1
fi
EXE="$RELEASE_DIR/$(exe_name)"
[ -f "$EXE" ] || { err "missing executable $EXE"; exit 1; }
[ -f "$RELEASE_DIR/README.txt" ] || { err "missing README.txt"; exit 1; }
ok "release dir: $(exe_name) ($(file_size "$EXE") bytes) + README.txt"

# ----------------------------------------------------------------------- 5
say "5. Also send the license separately (out-of-band channel in real life)"
ls -la "$LIC_PATH"
ok "license file: $(file_size "$LIC_PATH") bytes"

# ----------------------------------------------------------------------- 6
say "6. Customer runs the executable"
( cd "$RELEASE_DIR" && PORT="$PORT" HOST=127.0.0.1 LICENSE="$LIC_PATH" "./$(exe_name)" ) \
  > /tmp/ns-e2e-app.log 2>&1 &
APP_PID=$!
if ! wait_port "$PORT"; then
  err "executable failed to start on port $PORT"
  tail -c 800 /tmp/ns-e2e-app.log | tr -d '\000-\010\013-\037' >&2 || true
  exit 1
fi
ok "executable running on http://127.0.0.1:$PORT"

# ----------------------------------------------------------------------- 7
say "7. Smoke test the running app"
curl -fs "http://127.0.0.1:${PORT}/health"       | tee /tmp/e2e-health.json; echo
curl -fs "http://127.0.0.1:${PORT}/users"        | tee /tmp/e2e-users.json;  echo
curl -fs "http://127.0.0.1:${PORT}/greet/world"  | tee /tmp/e2e-greet.json;  echo
# Validate JSON shape.
for f in /tmp/e2e-health.json /tmp/e2e-users.json /tmp/e2e-greet.json; do
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$f" \
    || { err "invalid JSON in $f"; exit 1; }
done
ok "all 3 endpoints return valid JSON"

# ----------------------------------------------------------------------- 8
say "8. Confirm no source/customer data is recoverable from the binary"
# Distinctive needles (see header note for why we don't use the spec's
# regex verbatim).
if command -v strings >/dev/null 2>&1; then
  STRINGS_OUT=$(strings -a "$EXE")
else
  STRINGS_OUT=$(node -e 'const fs=require("fs"); const buf=fs.readFileSync(process.argv[1]); let cur=""; const out=[]; for (const b of buf){ if (b>=0x20 && b<0x7f){ cur+=String.fromCharCode(b); } else { if (cur.length>=4) out.push(cur); cur=""; } } if (cur.length>=4) out.push(cur); process.stdout.write(out.join("\\n"));' "$EXE")
fi
LEAKED=()
for needle in "ACME Corp" "feature_all" "/health" "/users" "/greet" "[sample-app]" "greeter" "stranger"; do
  if printf "%s" "$STRINGS_OUT" | grep -qF "$needle"; then
    LEAKED+=("$needle")
  fi
done
if [ ${#LEAKED[@]} -gt 0 ]; then
  err "LEAK! Distinctive strings recoverable: ${LEAKED[*]}"
  exit 1
fi
ok "Clean. (no distinctive source/customer strings in $(exe_name))"

# ----------------------------------------------------------------------- 9
say "9. Tamper test"
kill_exe "$(exe_name)"
wait "$APP_PID" 2>/dev/null || true

cp "$LIC_PATH" "$BAD_LIC_PATH"
sed -i.bak 's/ACME Corp/EVIL/' "$BAD_LIC_PATH"
rm -f "$BAD_LIC_PATH.bak"

# Run with the tampered license. We expect: non-zero exit + diagnostic
# containing INVALID_SIGNATURE (because changing "ACME Corp"→"EVIL" breaks
# the Ed25519 signature). If it starts up successfully, that's a security
# failure.
TAMPER_PORT=$((PORT+1))
( cd "$RELEASE_DIR" && timeout 15 env PORT="$TAMPER_PORT" HOST=127.0.0.1 LICENSE="$BAD_LIC_PATH" "./$(exe_name)" \
    > /tmp/ns-e2e-tamper.log 2>&1; echo $? > /tmp/ns-e2e-tamper.ec ) || true
EC=$(cat /tmp/ns-e2e-tamper.ec)
TAMPER_OUT=$(tr -d '\000-\010\013-\037' < /tmp/ns-e2e-tamper.log)

if [ "$EC" = "0" ]; then
  err "SECURITY FAIL — exe accepted a tampered license"
  exit 1
fi
if ! printf "%s" "$TAMPER_OUT" | grep -q "INVALID_SIGNATURE"; then
  err "tamper test exited $EC but did not report INVALID_SIGNATURE"
  printf "%s\n" "$TAMPER_OUT" >&2
  exit 1
fi
ok "Tamper correctly rejected. (exit $EC, INVALID_SIGNATURE diagnostic)"

printf "\n${GREEN}=================================${RESET}\n"
printf "${GREEN}== DONE — NodeShield E2E PASSED ==${RESET}\n"
printf "${GREEN}=================================${RESET}\n"
