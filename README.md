# NodeShield

**A code-protection pipeline for Node.js applications shipped to on-premises customer servers.**

> Status: All five phases complete (Bundle + Bytecode + Obfuscation + SEA single executable + license-gated startup + multi-platform builds & signing hooks).

---

## What NodeShield is

NodeShield is a CLI tool (`nodeshield`) that takes a normal Node.js project and turns it into a hardened, single-file executable that runs identically but reveals almost nothing on the customer's disk.

The pipeline composes five layers, each making reverse engineering more expensive:

```
┌────────────────────────────────────────────────────────────────┐
│  Source code  ─►  Bundle   ─►  Obfuscate  ─►  V8 Bytecode      │
│                    (esbuild)    (jso)          (bytenode)      │
│                                                  │             │
│                                                  ▼             │
│                                          ┌──────────────┐      │
│                                          │  SEA blob    │      │
│                                          │  + postject  │      │
│                                          └──────┬───────┘      │
│                                                 │              │
│                                                 ▼              │
│                                       ┌─────────────────────┐  │
│                                       │ Single native exec  │  │
│                                       │ (license-gated      │  │
│                                       │  by C++ addon)      │  │
│                                       └─────────────────────┘  │
└────────────────────────────────────────────────────────────────┘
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

# 2. (Phase 4+) Generate a dev keypair — DO NOT COMMIT keys/private.pem
node packages/cli/dist/index.js license init

# 3. Protect a Node.js project (Phase 1 form)
node packages/cli/dist/index.js build packages/sample-app --out ./out

# 4. Run the protected build
cd ./out && npm install && node index.js
```

---

## CLI reference

### `nodeshield build <project-dir> [--out <dir>] [--obfuscation=off|low|high] [--entry <file>]`

Runs the bundle → (obfuscate, Phase 2+) → bytecode pipeline. Produces `<out>/index.js` (tiny launcher), `<out>/app.jsc` (bytecode), and `<out>/package.json` with `bytenode` as the only runtime dep.

### `nodeshield package <project-dir> [--out <dir>] [--name <appname>] [--target <platform-arch>] [--obfuscation <level>] [--sign]`

Wraps a built project into a single native executable via Node SEA.

- `--target` defaults to `host` (current platform). Other valid targets: `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`. Cross-target builds download the matching upstream Node release into `.nodeshield-cache/node/<version>-<target>/` and reuse it on subsequent runs. The target's Node version always matches the host's, because the SEA blob is V8-version-specific.
- `--sign` runs the matching script under `scripts/` (`sign-macos.sh` / `sign-windows.sh` / `sign-linux.sh`). Each script checks the relevant env vars (`NODESHIELD_MACOS_IDENTITY`, `NODESHIELD_WIN_CERT`/`NODESHIELD_WIN_PASS`, or `NODESHIELD_GPG_KEY`) and either signs the binary or prints `SKIP: no signing cert configured` and exits 0, so the build still succeeds in dev environments without real certificates.

### `nodeshield license init`

*(Phase 4+)* Generates an Ed25519 keypair under `keys/`. Private key MUST stay on your build server.

### `nodeshield license generate --customer <name> --expires <YYYY-MM-DD> --features <a,b,c> --out <file>`

*(Phase 4+)* Issues a signed license file.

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

## Repository layout

```
nodeshield/
├── packages/
│   ├── cli/             # the nodeshield tool (TypeScript)
│   ├── native-license/  # C++ Ed25519 license validator (Phase 4+)
│   └── sample-app/      # Express app used as the test target
├── scripts/             # phase acceptance scripts (bash)
└── keys/                # gitignored; created by `nodeshield license init`
```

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

- Keep `keys/private.pem` offline (preferably on an HSM or air-gapped build host).
- Rotate the keypair per major release. Embedding a new public key into the native addon invalidates all prior licenses, which is a feature, not a bug.
- Never embed customer-identifying data into the public-key header. Licenses are per-customer; the binary is not.
- Ship license files out-of-band from binaries (e.g., over a separate channel or signed email).
- Treat the binary itself as confidential, even though it is hardened. Distribute over authenticated channels.

---

## Future options (out of scope here)

- Online license activation / phone-home
- Hardware-fingerprint binding (raises support burden — be careful)
- Anti-debug beyond `selfDefending` in the obfuscator
- A GUI installer
