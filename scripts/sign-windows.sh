#!/usr/bin/env bash
# NodeShield Windows Authenticode signing hook.
#
# Receives the produced executable as $1. If signing credentials are present
# in the environment, run `signtool`; otherwise log SKIP and exit 0.
#
# Required env (when signing for real):
#   NODESHIELD_WIN_CERT   Path to .pfx code-signing cert
#   NODESHIELD_WIN_PASS   Password for the .pfx
#   NODESHIELD_WIN_TS     (optional) Timestamp server URL,
#                         defaults to http://timestamp.digicert.com

set -euo pipefail

EXE="${1:?usage: sign-windows.sh <executable-path>}"

if [ ! -f "$EXE" ]; then
  echo "ERROR: executable not found: $EXE" >&2
  exit 1
fi

if [ -z "${NODESHIELD_WIN_CERT:-}" ] || [ -z "${NODESHIELD_WIN_PASS:-}" ]; then
  echo "SKIP: no signing cert configured (set NODESHIELD_WIN_CERT + NODESHIELD_WIN_PASS)"
  exit 0
fi

if ! command -v signtool >/dev/null 2>&1 && ! command -v signtool.exe >/dev/null 2>&1; then
  echo "ERROR: signtool.exe not found on PATH (need Windows SDK)" >&2
  exit 1
fi

TS="${NODESHIELD_WIN_TS:-http://timestamp.digicert.com}"

echo "+ signtool sign /f <cert> /fd sha256 /tr $TS /td sha256 $EXE"
signtool sign /f "$NODESHIELD_WIN_CERT" /p "$NODESHIELD_WIN_PASS" \
  /fd sha256 /tr "$TS" /td sha256 "$EXE"
signtool verify /pa "$EXE"
echo "SIGNED: $EXE"
