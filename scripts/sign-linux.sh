#!/usr/bin/env bash
# NodeShield Linux signing hook.
#
# Linux has no OS-level executable signing in the Windows/macOS sense. The
# closest standard practice is a GPG detached signature alongside the
# executable, which a customer can verify with `gpg --verify`.
#
# Required env (when signing for real):
#   NODESHIELD_GPG_KEY   Key ID, fingerprint, or email of the signing key
#   NODESHIELD_GPG_HOME  (optional) Override GNUPGHOME

set -euo pipefail

EXE="${1:?usage: sign-linux.sh <executable-path>}"

if [ ! -f "$EXE" ]; then
  echo "ERROR: executable not found: $EXE" >&2
  exit 1
fi

if [ -z "${NODESHIELD_GPG_KEY:-}" ]; then
  echo "SKIP: no GPG key configured (set NODESHIELD_GPG_KEY)"
  exit 0
fi

if ! command -v gpg >/dev/null 2>&1; then
  echo "ERROR: gpg not found on PATH" >&2
  exit 1
fi

GPG_ARGS=(--detach-sign --armor --local-user "$NODESHIELD_GPG_KEY" -o "${EXE}.sig" "$EXE")
if [ -n "${NODESHIELD_GPG_HOME:-}" ]; then
  GPG_ARGS=(--homedir "$NODESHIELD_GPG_HOME" "${GPG_ARGS[@]}")
fi

echo "+ gpg ${GPG_ARGS[*]}"
gpg "${GPG_ARGS[@]}"
gpg --verify "${EXE}.sig" "$EXE"
echo "SIGNED: ${EXE}.sig"
