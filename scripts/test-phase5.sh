#!/usr/bin/env bash
# Phase 5 acceptance: multi-platform builds + signing hooks.
#
# Steps:
#   1. Host build with --sign. Without signing certs in env, the hook must
#      print SKIP and exit 0; the build still succeeds. Verify the produced
#      executable is a valid PE/ELF/Mach-O for the host.
#   2. Cross-target build for linux-arm64. Downloads node-v<host>-linux-arm64
#      into .nodeshield-cache/node/<v>-linux-arm64/, extracts, packages.
#      Verifies the produced exe has the ELF AArch64 e_machine. Cross-target
#      exes are not executed here (we're on Windows).
#   3. Each signing hook handles its no-cert case gracefully when invoked
#      directly with a dummy file.
#
# If the cross-target download is not reachable (no network / sandbox), step
# 2 is skipped with a notice rather than failing.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

OUT_HOST="${PHASE5_OUT_HOST:-/tmp/ns5-host}"
OUT_ARM="${PHASE5_OUT_ARM:-/tmp/ns5-arm}"
SAMPLE_APP_DIR="$REPO_ROOT/packages/sample-app"
CLI_ENTRY="$REPO_ROOT/packages/cli/dist/index.js"
APP_NAME="${PHASE5_NAME:-mysecure-app}"
KEYS_DIR="$REPO_ROOT/keys"
LIC_VALID="${PHASE5_LIC:-/tmp/ns5-lic.json}"

CYAN='\033[36m'; GREEN='\033[32m'; RED='\033[31m'; YELLOW='\033[33m'; RESET='\033[0m'
log() { printf "${CYAN}[phase5]${RESET} %s\n" "$*"; }
ok()  { printf "${GREEN}[phase5] OK${RESET} %s\n" "$*"; }
err() { printf "${RED}[phase5] FAIL${RESET} %s\n" "$*" >&2; }
warn(){ printf "${YELLOW}[phase5] WARN${RESET} %s\n" "$*"; }

is_windows() { case "$OSTYPE" in msys*|cygwin*|win32) return 0;; esac; return 1; }

host_target() {
  local arch="x64"
  case "$(uname -m 2>/dev/null)" in
    arm64|aarch64) arch="arm64" ;;
  esac
  if is_windows; then echo "win32-$arch"
  elif [ "$(uname -s)" = "Darwin" ]; then echo "darwin-$arch"
  else echo "linux-$arch"
  fi
}

host_exe_name() {
  if is_windows; then echo "${APP_NAME}.exe"; else echo "$APP_NAME"; fi
}

# Read first 20 bytes of a file; return e_machine (bytes 18,19 little-endian)
# if it's an ELF, else "not ELF".
elf_machine() {
  node -e '
    const fs = require("fs");
    const buf = fs.readFileSync(process.argv[1]).subarray(0, 20);
    if (buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) {
      process.stdout.write("not-elf");
    } else {
      const m = buf.readUInt16LE(18);
      process.stdout.write("0x" + m.toString(16));
    }
  ' "$1"
}

# Read first 2 bytes; "MZ" = PE/Windows executable.
is_pe() {
  node -e '
    const fs = require("fs");
    const buf = fs.readFileSync(process.argv[1]).subarray(0, 2);
    process.stdout.write(buf[0] === 0x4d && buf[1] === 0x5a ? "yes" : "no");
  ' "$1"
}

kill_exe() {
  local name="$1"
  if is_windows; then taskkill //F //IM "$name" >/dev/null 2>&1 || true
  else pkill -f "$name" >/dev/null 2>&1 || true; fi
}

trap 'kill_exe "$(host_exe_name)"; kill_exe node.exe' EXIT

# ------------------------------------------------------------------- step 0
log "0. CLI build + license prep"
( cd packages/cli && npm run build --silent ) || { err "CLI build failed"; exit 1; }
[ -f "$CLI_ENTRY" ] || { err "CLI entry not built"; exit 1; }
if [ ! -f "$KEYS_DIR/private.pem" ] || [ ! -f "$KEYS_DIR/public.pem" ]; then
  node "$CLI_ENTRY" license init --keys-dir "$KEYS_DIR" >/dev/null 2>&1 || {
    err "license init failed"; exit 1;
  }
fi
node "$CLI_ENTRY" license generate --customer "ACME Corp" --expires 2027-12-31 \
  --features all --out "$LIC_VALID" >/dev/null
ok "CLI built + license issued"

# ------------------------------------------------------------------- step 1
log "1. Host build with --sign (expect SKIP, build still succeeds)"
kill_exe "$(host_exe_name)"; sleep 1
rm -rf "$OUT_HOST" 2>/dev/null || true
# Make sure no signing env vars are set.
unset NODESHIELD_MACOS_IDENTITY NODESHIELD_WIN_CERT NODESHIELD_WIN_PASS NODESHIELD_GPG_KEY 2>/dev/null || true

node "$CLI_ENTRY" package "$SAMPLE_APP_DIR" --out "$OUT_HOST" --name "$APP_NAME" --sign \
  > /tmp/ns-phase5-host.log 2>&1 || {
  err "host package --sign failed"; tail -30 /tmp/ns-phase5-host.log >&2; exit 1;
}
HOST_EXE="$OUT_HOST/$(host_exe_name)"
[ -f "$HOST_EXE" ] || { err "missing $HOST_EXE"; exit 1; }
ok "host package produced $(host_exe_name)"

# Hook reported SKIP (no cert configured)?
if ! grep -q "SKIP" /tmp/ns-phase5-host.log; then
  err "sign hook did not emit SKIP message"
  tail -20 /tmp/ns-phase5-host.log >&2; exit 1
fi
ok "sign hook reported SKIP (no cert configured)"

# Host file has the right shape?
if is_windows; then
  if [ "$(is_pe "$HOST_EXE")" != "yes" ]; then
    err "host exe is not a PE (no MZ header)"; exit 1
  fi
  ok "host exe has PE/MZ header"
else
  M=$(elf_machine "$HOST_EXE")
  if [ "$M" = "not-elf" ]; then
    err "host exe is not an ELF"; exit 1
  fi
  ok "host exe ELF e_machine: $M"
fi

# Quick functional sanity check: the host exe still launches.
( cd "$OUT_HOST" && LICENSE="$LIC_VALID" PORT=3801 HOST=127.0.0.1 "./$(host_exe_name)" \
    > /tmp/ns-phase5-app.log 2>&1 ) &
HOST_PID=$!
sleep 4
if curl -fs http://127.0.0.1:3801/health >/dev/null 2>&1; then
  ok "host exe serves traffic"
else
  err "host exe did not serve /health"
  tail -c 500 /tmp/ns-phase5-app.log | tr -d '\000-\010\013-\037' >&2 || true
  kill_exe "$(host_exe_name)"; exit 1
fi
kill_exe "$(host_exe_name)"
wait "$HOST_PID" 2>/dev/null || true

# ------------------------------------------------------------------- step 2
log "2. Cross-target build for linux-arm64"
rm -rf "$OUT_ARM" 2>/dev/null || true
node "$CLI_ENTRY" package "$SAMPLE_APP_DIR" --out "$OUT_ARM" --name "$APP_NAME" \
  --target linux-arm64 > /tmp/ns-phase5-arm.log 2>&1 || true
CROSS_EC=$?

if grep -q "Timed out\|ENOTFOUND\|ECONNREFUSED\|HTTP 4\|HTTP 5\|getaddrinfo" /tmp/ns-phase5-arm.log; then
  warn "linux-arm64 download not reachable in this environment — skipping cross-target check"
  warn "  (log: /tmp/ns-phase5-arm.log)"
elif [ ! -f "$OUT_ARM/$APP_NAME" ]; then
  err "cross-target build for linux-arm64 failed unexpectedly"
  tail -30 /tmp/ns-phase5-arm.log >&2
  exit 1
else
  ARM_EXE="$OUT_ARM/$APP_NAME"
  M=$(elf_machine "$ARM_EXE")
  if [ "$M" = "not-elf" ]; then
    err "linux-arm64 output is not ELF"; exit 1
  fi
  if [ "$M" != "0xb7" ]; then
    err "linux-arm64 exe has e_machine $M, expected 0xb7 (AArch64)"; exit 1
  fi
  ok "linux-arm64 exe is ELF AArch64 (e_machine=0xb7), size=$(node -e 'process.stdout.write(String(require("fs").statSync(process.argv[1]).size))' "$ARM_EXE") bytes"
fi

# ------------------------------------------------------------------- step 3
log "3. Each sign hook handles no-cert case gracefully"
# Create a dummy "exe" to feed the hooks (they only inspect env, not the file
# contents, in their SKIP path).
DUMMY="/tmp/ns-phase5-dummy.bin"
node -e 'require("fs").writeFileSync(process.argv[1], "stub", { mode: 0o755 })' "$DUMMY"
for hook in sign-macos.sh sign-windows.sh sign-linux.sh; do
  out=$(bash "$REPO_ROOT/scripts/$hook" "$DUMMY" 2>&1) || {
    err "$hook exited non-zero in skip path: $out"; exit 1;
  }
  if ! echo "$out" | grep -q "SKIP"; then
    err "$hook did not print SKIP without env: $out"; exit 1
  fi
  printf "    %-20s ${GREEN}SKIP message OK${RESET}\n" "$hook"
done
ok "all 3 sign hooks no-op gracefully without credentials"

printf "\n${GREEN}=== Phase 5 PASSED ===${RESET}\n"
