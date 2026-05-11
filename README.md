# NodeShield

**A code-protection pipeline for Node.js applications shipped to on-premises customer servers.**

> Status: All five phases complete (Bundle + Bytecode + Obfuscation + SEA single executable + license-gated startup + multi-platform builds & signing hooks).

---

## What NodeShield is

NodeShield is a CLI tool (`nodeshield`) that takes a normal Node.js project and turns it into a hardened, single-file executable that runs identically but reveals almost nothing on the customer's disk.

The pipeline composes five layers, each making reverse engineering more expensive:

```
┌────────────────────────────────────────────────────────────────────┐
│  Source code  ─►  esbuild  ─►  javascript-  ─►  V8 bytecode        │
│                   bundle       obfuscator       (bytenode)         │
│                                                     │              │
│                                                     ▼              │
│                                            ┌────────────────┐      │
│                                            │  SEA blob      │      │
│                                            │  + postject    │      │
│                                            └───────┬────────┘      │
│                                                    │               │
│                                                    ▼               │
│                                         ┌────────────────────────┐ │
│                                         │  Single native exec    │ │
│                                         │  (license-gated by     │ │
│                                         │   embedded Ed25519     │ │
│                                         │   WASM validator)      │ │
│                                         └────────────────────────┘ │
└────────────────────────────────────────────────────────────────────┘
```

---

## Threat model — what this protects against and what it doesn't

**It does protect against:**
- Customers casually reading your source on their server
- `grep`/`strings` recovering business logic, prompts, API endpoints, or hardcoded strings
- A junior dev decompiling with a few clicks and copy-pasting your IP
- Sharing the binary without a license file (Phase 4)

**It does NOT protect against:**
- A determined, skilled attacker with root and time. V8 bytecode can be dumped and partially decompiled; obfuscation can be undone; native code can be reverse-engineered with IDA/Ghidra
- Memory dumps while the process runs
- Side-channel attacks against the license validator
- A customer recording the network traffic the app produces

Think of NodeShield as **raising the cost of reverse engineering by 1–2 orders of magnitude**, not as an impassable wall. For most B2B SaaS-on-prem deployments that is sufficient.

---

## Quickstart

```bash
# 1. Install workspaces and build the CLI
npm install
npm run build:cli

# 2. Generate a one-time Ed25519 keypair on your build host.
#    keys/private.pem is gitignored — DO NOT COMMIT IT.
node packages/cli/dist/index.js license init

# 3. Issue a customer license signed with that private key.
node packages/cli/dist/index.js license generate \
  --customer "ACME Corp" \
  --expires 2027-12-31 \
  --features feature_all \
  --out /tmp/acme.lic

# 4. Protect the sample app into a single native executable.
node packages/cli/dist/index.js package packages/sample-app \
  --out /tmp/release \
  --name acme-app \
  --target host

# 5. The customer receives just two files: the executable and a README.txt.
#    The license is shipped out-of-band on a separate channel.
ls /tmp/release/                              # acme-app[.exe] + README.txt

# 6. Customer runs the executable, pointing it at their license.
LICENSE=/tmp/acme.lic /tmp/release/acme-app   # serves on http://127.0.0.1:3000
```

To see the full pipeline (init → generate → package → run → leak-check →
tamper-reject) in one shot, run `bash scripts/test-e2e.sh`.

---

## CLI reference

### `nodeshield build <project-dir> [--out <dir>] [--obfuscation=off|low|high] [--entry <file>]`

Runs the bundle → obfuscate → bytecode pipeline. Produces `<out>/index.js` (a 57-byte launcher that does `require('bytenode'); require('./app.jsc')`), `<out>/app.jsc` (the V8 bytecode), and `<out>/package.json` with `bytenode` as the only runtime dep. Use this when you want a node-runnable directory rather than a fully-packaged executable.

`--obfuscation` defaults to `high`. The `low` preset skips control-flow flattening and dead-code injection for faster builds; `off` is a pass-through.

### `nodeshield package <project-dir> [--out <dir>] [--name <appname>] [--target <platform-arch>] [--obfuscation <level>] [--sign]`

Wraps a built project into a single native executable via Node SEA.

- `--target` defaults to `host` (current platform). Other valid targets: `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`. Cross-target builds download the matching upstream Node release into `.nodeshield-cache/node/<version>-<target>/` and reuse it on subsequent runs. The target's Node version always matches the host's, because the SEA blob is V8-version-specific.
- `--sign` runs the matching script under `scripts/` (`sign-macos.sh` / `sign-windows.sh` / `sign-linux.sh`). Each script checks the relevant env vars (`NODESHIELD_MACOS_IDENTITY`, `NODESHIELD_WIN_CERT`/`NODESHIELD_WIN_PASS`, or `NODESHIELD_GPG_KEY`) and either signs the binary or prints `SKIP: no signing cert configured` and exits 0, so the build still succeeds in dev environments without real certificates.

### `nodeshield license init [--keys-dir <dir>]`

Generates an Ed25519 keypair under `keys/` (`private.pem` mode 0600, `public.pem` plain text). Refuses to clobber an existing keypair — delete by hand if you really want to rotate. The same call writes the public-key embed file at `packages/native-license/include/public_key.js`; every subsequent `build` / `package` refreshes that embed from `keys/public.pem`.

The private key MUST stay on your build host (preferably an HSM or offline build server in production).

### `nodeshield license generate --customer <name> --expires <YYYY-MM-DD> --features <a,b,c> --out <file> [--private-key <pem>]`

Signs a license payload `{ customer, expires, features, issued }` with the private key and writes a JSON file `{ payload, signature }` to `--out`. The signature is a detached Ed25519 over a canonical JSON serialisation of the payload (keys sorted at every depth, compact form), so the verifier inside the binary always reconstructs identical bytes to sign over.

### `nodeshield license verify --license <file> [--public-key <pem>]`

JS-side verification, useful for testing. Produces the same go/no-go decision the WASM validator inside a packaged executable produces. Exits 1 with a diagnostic code (`NOT_FOUND`, `INVALID_JSON`, `INVALID_SHAPE`, `INVALID_SIGNATURE`, `EXPIRED`) on failure.

### `nodeshield license embed [--public-key <pem>]`

Manually regenerates `packages/native-license/include/public_key.js` from a PEM. Normally not needed — `build` and `package` run this automatically when `keys/public.pem` exists.

---

## Phase status

| Phase | What it adds | Status |
|-------|--------------|--------|
| 1 | Bundle + V8 bytecode | ✅ |
| 2 | Obfuscation pass (`--obfuscation=off\|low\|high`) | ✅ |
| 3 | SEA single executable (`nodeshield package`) | ✅ |
| 4 | Ed25519 license validation (WASM via libsodium) | ✅ |
| 5 | Multi-platform builds (`--target`) + signing hooks (`--sign`) | ✅ |

---

## Running the tests

```bash
# Vitest unit tests for the pipeline modules (bundle, obfuscate, bytecode,
# launcher). Currently 10/10 green.
npm --workspace=@nodeshield/cli run test

# Per-phase acceptance — each script can be run independently.
bash scripts/test-phase1.sh    # bundle + bytecode pipeline
bash scripts/test-phase2.sh    # obfuscation: 0 user-source leaks in app.jsc
bash scripts/test-phase3.sh    # SEA exe: 89 MB, starts in <1 s
bash scripts/test-phase4.sh    # license-gated startup (valid/missing/tamper/expired)
bash scripts/test-phase5.sh    # host + cross-target linux-arm64 + sign hooks

# Full end-to-end demo — 9 steps from key generation through tamper rejection.
bash scripts/test-e2e.sh
```

On Windows use Git Bash or WSL to run these. Each script timeouts every long
operation; none of them can hang the terminal indefinitely.

---

## Repository layout

```
nodeshield/
├── packages/
│   ├── cli/                       # nodeshield tool (TypeScript, strict)
│   │   ├── src/
│   │   │   ├── commands/          # build, package, license
│   │   │   ├── pipeline/          # bundle, obfuscate, bytecode, sea,
│   │   │   │                      # platforms, downloader, launcher
│   │   │   ├── license/           # keys, canonical-JSON, sign, verify, embed
│   │   │   └── utils/             # logger, paths, run
│   │   └── tests/                 # vitest unit tests for the pipeline
│   ├── native-license/            # Ed25519 license validator
│   │   ├── index.js               # WASM-backed validateLicense()
│   │   └── include/public_key.js  # gitignored; regenerated on every build
│   └── sample-app/                # Express app used as the test target
│       └── src/{routes,services}/ # /health, /users, /greet/:name
├── scripts/
│   ├── test-phase{1,2,3,4,5}.sh   # per-phase acceptance
│   ├── test-e2e.sh                # full end-to-end demo
│   └── sign-{macos,windows,linux}.sh  # signing hooks
├── keys/                          # gitignored, created by `license init`
└── .nodeshield-cache/             # gitignored; per-target node binaries +
                                   # intermediate bundle/obf artefacts
```

---

## Build prerequisites

You need these on the **build host** (the machine where you produce releases):

- **Node.js 20+** (this repo is exercised on 22.15.0). The host's Node version is also the runtime for the cross-target binaries, because the SEA blob is V8-version-specific.
- **npm 10+** for workspaces.
- **bash** — the acceptance and demo scripts are bash. On Windows use **Git Bash** or **WSL**; the CLI itself works in any shell.
- **System `tar`** — used to extract downloaded cross-target Node binaries. Present out of the box on macOS, Linux, and Windows 10+.
- **Network access to `nodejs.org/dist`** (one-time, per `--target`). Cached afterwards in `.nodeshield-cache/node/`.
- **Real signing certificates** — only required if you pass `--sign`. Without them the hooks print `SKIP` and the build still succeeds.

Notably *not* required (thanks to the WASM-based license validator):

- ❌ Visual Studio Build Tools / MSVC / cmake — would only be needed if validation were a native C++ addon. NodeShield uses libsodium-wrappers (precompiled WASM) instead.
- ❌ Per-target prebuilds — one source tree builds for every target.

Customers run the executable directly. They do not need Node, npm, build tools, or even Internet access. The only requirement on the customer side is that their OS+CPU matches one of the targets you packaged.

---

## Known limitations

- **Test scripts are bash**: on Windows, run them via WSL or Git Bash. The CLI itself is cross-platform.
- **V8 bytecode preserves string constants** (Phase 1 only). `bytenode` removes the JS source structure (function bodies, variable names, control flow), but **string literals from the source survive in V8's constant pool**. A grep over a Phase 1 `.jsc` for `"/health"`, `"x-powered-by"`, or `"Hello, "` will hit. **Phase 2's obfuscation pass eliminates this** by replacing user-source literals with an indexed, RC4-encoded string array before bytecode compilation. As of Phase 2, all 14 sample-app source strings the test probes for return zero hits.
- **Library debug strings still leak after Phase 2.** Express's internal `debug('express:router')` calls and `mime-db`'s `"application/express"` MIME entry survive obfuscation because they live inside the express package and the obfuscator doesn't always encode short third-party strings. This is library noise, not user IP — Phase 2's test reports them informationally rather than failing.
- **Stock Node binary strings appear in the SEA exe.** Phase 3 produces an executable that is ~85 MB host Node + ~5 MB protected blob. `strings <exe>` will hit literals from Node's own source — `"Hello, world!"`, `"shutting down"`, the names `Bob`/`Carol`/`engineer` (used in Node's tests/comments), etc. **These are not leaks from the user's app**; they're pre-existing in vanilla Node. The Phase 3 acceptance script restricts its needle list to literals that are unique to the user source (`stranger`, `/health`, `[sample-app]`, etc.) so vanilla-Node noise doesn't produce false positives.
- **Short 4-letter strings randomly match base64 inside vanilla Node.** The spec's Phase 4 assertion `strings exe | grep -c "ACME" == 0` is unreliable: vanilla Node contains large base64-encoded WASM modules (notably from `wasi` and various test fixtures) and TLS root certs in DER+base64 form, and a 4-character substring like `ACME` will hit somewhere in there by chance. The Phase 4 test checks the full distinctive customer string (`"ACME Corp"`, with the space) plus the feature flags. Both correctly report 0 in the packaged exe.
- **Phase 4 is WASM, not C++ (deliberate deviation).** The original spec called for a native C++ addon (node-addon-api + cmake-js / node-gyp + vendored TweetNaCl). The development environment used to build this had Python and node-gyp but **no MSVC, no cmake, no Visual Studio** — there is no way to compile a `.node` file on Windows without VS Build Tools. After flagging the blocker and asking, the chosen alternative was `libsodium-wrappers` (precompiled WebAssembly Ed25519). Validation still runs in compiled code (WASM bytecode embedded in the SEA blob) and the public key is still baked in at build time via `packages/native-license/include/public_key.js`. The WASM blob is bundled by esbuild, obfuscated, V8-bytecode-compiled, and stored inside the SEA executable just like everything else.
- **Spec deviations made for working code.** Two settings from the spec's high preset had to be turned off:
  - `selfDefending: true` — its beautification detector trips when `bytenode` re-serialises the JS to V8 bytecode, hanging the process at startup.
  - `transformObjectKeys: true` — produces `TypeError: Cannot set properties of undefined` inside Express internals at runtime.
  Both deviations are documented inline in `packages/cli/src/pipeline/obfuscate.ts`. The remaining layers (controlFlowFlattening, deadCodeInjection, stringArray + RC4, hex identifiers, bytecode wrapping, SEA in Phase 3+) provide defense in depth without them.
- **Cross-target builds need network access to `nodejs.org/dist`**. The downloader caches per-target binaries in `.nodeshield-cache/node/<version>-<target>/`, so subsequent builds are offline-capable. The Phase 5 test script falls back to a clear skip message if the download isn't reachable rather than hard-failing. Note: the WASM-based Phase 4 approach means there's no native addon to prebuild per target — one source tree builds for every target.
- **`tar` on Git Bash + Windows paths** required a small fix in the downloader: tar interprets `D:\foo` as `host:path` (rsh-style), so the extractor `cd`s into the archive's directory and feeds tar only the basename. System tar on Win10+, macOS, and Linux all handle tar.gz and zip via `-xf` autodetection after that.
- **Production private-key handling is out of scope** for this repo. Treat `keys/private.pem` as dev-only and use an HSM or KMS in production.

---

## Security recommendations

- **Keep `keys/private.pem` offline.** Preferably on an HSM, YubiKey, or air-gapped build host. The repo's `.gitignore` covers `keys/` but that only protects against accidental commits — losing the file or having it copied off the build host invalidates every license the public key will ever validate.
- **Rotate the keypair per major release.** Embedding a new public key into the binary invalidates every prior license, which is a feature — it lets you cleanly cut over customers when shipping a new major version, and it limits blast radius if the private key is ever suspected of being compromised.
- **Never embed customer-identifying data into the binary itself.** Licenses are per-customer; the binary is not. Phase 4's design — customer name flows through the runtime license file, never through the build — keeps `strings <exe> | grep "ACME Corp"` clean.
- **Ship license files out-of-band from binaries.** Email the license over a separate channel, or send through a customer portal. Bundling a license with the binary destroys the per-customer revocation property.
- **Treat the binary itself as confidential**, even though it is hardened. Distribute over authenticated channels with at-rest encryption. NodeShield raises the cost of reverse engineering by 1–2 orders of magnitude; it does not make the binary safe to post on a public CDN.
- **Watch the auto-generated `packages/native-license/include/public_key.js`.** It is gitignored on purpose — it changes every time `license init` runs and committing it would just create merge conflicts. The file contains only the *public* key (hex-encoded) so even a leaked copy is harmless, but freshness matters: an old embed paired with a new private key produces signatures the binary rejects.

---

## Future options (out of scope here)

- Online license activation / phone-home
- Hardware-fingerprint binding (raises support burden — be careful)
- Anti-debug beyond `selfDefending` in the obfuscator
- A GUI installer
