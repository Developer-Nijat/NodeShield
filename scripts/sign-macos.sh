#!/usr/bin/env bash
# NodeShield macOS code-signing hook.
#
# Receives the produced executable as $1. If signing credentials are present
# in the environment, run `codesign`; otherwise log SKIP and exit 0 so the
# build still succeeds in dev environments without a Developer ID cert.
#
# Required env (when signing for real):
#   NODESHIELD_MACOS_IDENTITY   Codesign identity, e.g. "Developer ID
#                               Application: ACME Corp (TEAMID)"
#   NODESHIELD_MACOS_ENTITLE    Path to an entitlements .plist file
#                               (optional; runtime hardening if absent)

set -euo pipefail

EXE="${1:?usage: sign-macos.sh <executable-path>}"

if [ ! -f "$EXE" ]; then
  echo "ERROR: executable not found: $EXE" >&2
  exit 1
fi

if [ -z "${NODESHIELD_MACOS_IDENTITY:-}" ]; then
  echo "SKIP: no signing cert configured (set NODESHIELD_MACOS_IDENTITY)"
  exit 0
fi

if ! command -v codesign >/dev/null 2>&1; then
  echo "ERROR: codesign not found on PATH (are you on macOS?)" >&2
  exit 1
fi

ARGS=("--sign" "$NODESHIELD_MACOS_IDENTITY" "--force" "--timestamp" "--options" "runtime")
if [ -n "${NODESHIELD_MACOS_ENTITLE:-}" ] && [ -f "$NODESHIELD_MACOS_ENTITLE" ]; then
  ARGS+=("--entitlements" "$NODESHIELD_MACOS_ENTITLE")
fi
ARGS+=("$EXE")

echo "+ codesign ${ARGS[*]}"
codesign "${ARGS[@]}"
codesign --verify --strict --deep --verbose=2 "$EXE"
echo "SIGNED: $EXE"
