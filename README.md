# NodeShield

**A code-protection pipeline for Node.js applications shipped to on-premises customer servers.**

NodeShield takes a normal Node.js project and turns it into a hardened, single-file native executable that runs identically but reveals almost nothing on the customer's disk. One source tree builds for Linux, macOS, and Windows on x64 or arm64. No Node.js, no `npm install`, no source files leave your network.

```
  Your project           NodeShield                Customer server
 ─────────────         ─────────────              ────────────────
  server.js     ───►   bundle + obfuscate    ───► single .exe / ELF binary
  package.json         + V8 bytecode              + license.json
  node_modules         + SEA wrap                 (run via PM2 / systemd /
                       + Ed25519 license gate      Docker / nginx upstream)
```

---

## Table of contents

- [Why NodeShield](#why-nodeshield)
- [How it works](#how-it-works)
- [Threat model](#threat-model)
- [Supported targets](#supported-targets)
- [Quickstart](#quickstart)
- [CLI reference](#cli-reference)
- [Performance characteristics](#performance-characteristics)
- [Build prerequisites](#build-prerequisites)
- [Comparison with alternatives](#comparison-with-alternatives)
- [Repository layout](#repository-layout)
- [Testing](#testing)
- [Security recommendations](#security-recommendations)
- [Known limitations](#known-limitations)
- [Implementation notes](#implementation-notes)
- [Roadmap](#roadmap)

---

## Why NodeShield

You sell a Node.js application to enterprise customers. They install it on **their own servers** — in their datacenter, behind their firewall, on a VM you cannot reach.

Without protection, that means:

- Anyone with shell access to that server can `cat server.js` and read your business logic.
- Your prompts, API endpoints, customer-onboarding flow, pricing rules, and proprietary algorithms are sitting in plain text in `/opt/your-app/`.
- A customer can copy `node_modules/` and a `git init` to bootstrap a clone.
- There is no enforcement: a single binary will run on every customer's server forever, with no expiry, no per-tenant gating, no revocation.

The traditional ways to address this — full SaaS, VPN tunnels back to your cloud, Electron-style packagers — each break some constraint (data residency, network egress rules, customer trust model, support load).

NodeShield is the boring solution: a hardened single-file binary that **looks and behaves like any other server-side service**, but raises the cost of reverse-engineering by 1–2 orders of magnitude and gates startup on a signed, expiring license you control.

---

## How it works

The pipeline composes five layers, each making reverse engineering more expensive than the last:

```
┌────────────────────────────────────────────────────────────────────┐
│                                                                    │
│   server.js + node_modules                                         │
│             │                                                      │
│             ▼                                                      │
│       [1] esbuild bundle  ────►  single bundle.js (~1-2 MB)        │
│             │                                                      │
│             ▼                                                      │
│       [2] javascript-obfuscator                                    │
│           - controlFlowFlattening                                  │
│           - deadCodeInjection                                      │
│           - stringArray + RC4                                      │
│           - hexadecimal identifiers                                │
│             │                                                      │
│             ▼                                                      │
│       [3] V8 bytecode (bytenode)  ─►  app.jsc (~20-25 MB)          │
│             │                                                      │
│             ▼                                                      │
│       [4] SEA blob + postject injection                            │
│             │                                                      │
│             ▼                                                      │
│       [5] Single native executable (~85-150 MB)                    │
│           + license-gated startup (Ed25519 WASM verifier)          │
│           + per-target Node binary (linux-x64 / arm64 / etc.)      │
│                                                                    │
└────────────────────────────────────────────────────────────────────┘
```

| Layer            | What it adds                                                                | What it costs                                  |
| ---------------- | --------------------------------------------------------------------------- | ---------------------------------------------- |
| Bundle           | Inlines `node_modules`; defeats `cat node_modules/foo/index.js`             | None                                           |
| Obfuscate        | Removes structure, encrypts string literals, flattens control flow          | +30-90 s build time; runtime <2% slower        |
| Bytecode         | Removes JS source entirely; only V8 bytecode remains                        | +5-10 s build time; +5-15% memory at runtime   |
| SEA              | Wraps everything inside a Node binary — one file, no install                | +80-110 MB on-disk (Node runtime)              |
| License gate     | Ed25519-signed license required at startup; customer-bound, expiring        | <50 ms startup; one separate `license.json`    |

---

## Threat model

**NodeShield does protect against:**

- Customers casually reading your source on their server
- `grep`/`strings` recovering business logic, prompts, API endpoints, or hardcoded strings
- A junior dev decompiling with a few clicks and copy-pasting your IP
- Distributing the binary without a valid, in-date license
- A single licensed customer running additional instances after expiry

**NodeShield does NOT protect against:**

- A determined, skilled attacker with root access and weeks of time. V8 bytecode can be partially decompiled; obfuscation can be undone; binary patching is always possible in principle
- Memory dumps while the process is running
- Side-channel attacks against the license validator
- A customer recording the network traffic the app produces

Think of NodeShield as **raising the cost of reverse engineering by 1–2 orders of magnitude**, not as an impassable wall. For most B2B SaaS-on-prem deployments that is sufficient.

If you need stronger guarantees (TEE / SGX, attestation, hardware-bound licensing), NodeShield gives you a foundation to build on — but those mechanisms are out of scope here.

---

## Supported targets

Cross-compilation works from any host to any target. The host's Node version is the runtime for every target you build, because the SEA blob is V8-version-specific.

| Target          | OS / Arch                | Output       | Tested      |
| --------------- | ------------------------ | ------------ | ----------- |
| `linux-x64`     | Linux x86_64             | ELF binary   | yes         |
| `linux-arm64`   | Linux ARM64 (Graviton)   | ELF binary   | yes         |
| `darwin-arm64`  | macOS Apple Silicon      | Mach-O       | hooks ready |
| `darwin-x64`    | macOS Intel              | Mach-O       | hooks ready |
| `win32-x64`     | Windows 10+ x86_64       | PE `.exe`    | yes         |
| `win32-arm64`   | Windows on ARM           | PE `.exe`    | hooks ready |

"Tested" means the binary has been built and observed running on a real host of that target. "Hooks ready" means the build pipeline produces a correct binary file, but the project does not currently have CI on that platform.

Node 20.x and 22.x are supported on the build host. The runtime Node version is whatever the build host had at build time, so customers on, say, an old Linux distro do not need any local Node.

---

## Quickstart

```bash
# 1. Install workspaces and build the CLI.
npm install
npm run build:cli

# 2. Generate a one-time Ed25519 keypair on your build host.
#    keys/private.pem is gitignored and never leaves this machine.
node packages/cli/dist/index.js license init

# 3. Issue a customer license signed with that private key.
node packages/cli/dist/index.js license generate \
  --customer "ACME Corp" \
  --expires 2027-12-31 \
  --features feature_all \
  --out /tmp/acme.lic

# 4. Protect the sample app into a single native executable for the host.
node packages/cli/dist/index.js package packages/sample-app \
  --out /tmp/release \
  --name acme-app \
  --target host

# 5. The customer receives just two things: the executable and a README.
#    The license file is shipped through a separate channel.
ls /tmp/release/                              # acme-app[.exe] + README.txt

# 6. Customer runs the executable, pointing it at their license.
LICENSE=/tmp/acme.lic /tmp/release/acme-app   # serves on http://127.0.0.1:3000
```

To run the full pipeline (init → generate → package → run → leak-check → tamper-reject) end to end, run:

```bash
bash scripts/test-e2e.sh
```

For a deep walkthrough of how to wire NodeShield into an existing project and deploy it via PM2 / systemd / Docker, see **[USAGE.md](USAGE.md)**.

---

## CLI reference

The CLI is invoked as `node packages/cli/dist/index.js <command> ...`. If you `npm link` or install globally, it is available as `nodeshield`.

### `nodeshield license init [--keys-dir <dir>]`

Generates an Ed25519 keypair under `keys/`:

- `private.pem` (mode 0600) — **must stay on the build host.** Treat like an SSH host key.
- `public.pem` — embedded at build time into every binary you produce.

Refuses to clobber an existing keypair; rotate by deleting the directory and re-running. The same call writes the public-key embed file at `packages/native-license/include/public_key.js`; every subsequent `build` / `package` refreshes that embed from `keys/public.pem`.

### `nodeshield license generate --customer <name> --expires <YYYY-MM-DD> --features <a,b,c> --out <file>`

Signs a payload `{ customer, expires, features, issued }` with the private key and writes `{ payload, signature }` to `--out`. The signature is a detached Ed25519 over a canonical JSON serialization (keys sorted at every depth, compact form), so the verifier inside the binary always reconstructs identical bytes.

Optional: `--private-key <pem>` to override the default `keys/private.pem`.

### `nodeshield license verify --license <file>`

JS-side verification, useful for testing. Produces the same go/no-go decision the WASM validator inside a packaged executable produces. Exits 0 on success or 1 with a diagnostic code on failure (`NOT_FOUND`, `INVALID_JSON`, `INVALID_SHAPE`, `INVALID_SIGNATURE`, `EXPIRED`).

### `nodeshield license embed [--public-key <pem>]`

Manually regenerates `packages/native-license/include/public_key.js` from a PEM. Normally not needed — `build` and `package` run this automatically when `keys/public.pem` exists.

### `nodeshield build <project-dir> [options]`

Runs the bundle → obfuscate → bytecode pipeline. Produces a node-runnable directory rather than a single executable. Useful when you want the protected artifact but plan to wrap it yourself, or for debugging.

Options:

- `--out <dir>` — output directory (defaults to a temp directory).
- `--obfuscation off|low|high` — default `high`. `low` skips control-flow flattening and dead-code injection for faster builds; `off` is a pass-through.
- `--entry <file>` — override the entry script (defaults to `package.json`'s `main`).

Output: `<out>/index.js` (a tiny launcher that does `require('bytenode'); require('./app.jsc')`), `<out>/app.jsc` (the V8 bytecode), and `<out>/package.json` with `bytenode` as the only runtime dep.

### `nodeshield package <project-dir> [options]`

Wraps a built project into a single native executable via Node SEA. This is the command you normally use.

Options:

- `--out <dir>` — output directory.
- `--name <appname>` — base name of the executable. `.exe` is appended on Windows targets.
- `--target <id>` — defaults to `host`. Valid: `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`. Cross-target builds download the matching upstream Node release into `.nodeshield-cache/node/<version>-<target>/` and reuse it on subsequent runs.
- `--obfuscation off|low|high` — passes through to the build step.
- `--sign` — runs the matching script under `scripts/sign-<platform>.sh`. Each script checks the relevant env vars (`NODESHIELD_MACOS_IDENTITY`, `NODESHIELD_WIN_CERT` + `NODESHIELD_WIN_PASS`, or `NODESHIELD_GPG_KEY`) and either signs the binary or prints `SKIP: no signing cert configured` and exits 0, so the build still succeeds in dev environments without real certificates.

Output: `<out>/<appname>[.exe]` (the executable) and `<out>/README.txt` (a customer-facing note about how to run it).

---

## Performance characteristics

Reference numbers from the sample-app on a Windows 11 host with Node 22.15.0 (your numbers will vary with project size):

| Stage                      | Cold time       | Output size                   |
| -------------------------- | --------------- | ----------------------------- |
| Bundle                     | ~2 s            | 1.6 MB                        |
| Obfuscate (`high`)         | ~60 s           | 11 MB                         |
| Bytecode compile           | ~5 s            | 22 MB                         |
| SEA wrap + postject inject | ~3 s            | 107 MB (win32-x64 host build) |
| Cross-target linux-x64     | ~70 s + 5 s DL  | 145 MB                        |

| Runtime metric              | Value                                              |
| --------------------------- | -------------------------------------------------- |
| Startup overhead            | <100 ms (bytecode + license check)                 |
| Throughput vs. plain `node` | within 1–2% on a CPU-bound workload                |
| Memory at idle              | +5-15% vs. plain `node` (V8 keeps bytecode in heap)|
| First-request latency       | unchanged                                          |

The build is roughly linear in source size. The obfuscation pass is the dominant cost; switching to `--obfuscation low` cuts build time by ~50% at the cost of weaker obfuscation.

---

## Build prerequisites

You need these on the **build host** (the machine where you produce releases):

- **Node.js 20+** (this repo is exercised on 22.15.0).
- **npm 10+** for workspaces.
- **bash** — the acceptance and demo scripts are bash. On Windows use Git Bash or WSL; the CLI itself works in any shell.
- **System `tar`** — used to extract downloaded cross-target Node binaries. Present out of the box on macOS, Linux, and Windows 10+.
- **Network access to `nodejs.org/dist`** (one-time, per `--target`). Cached afterwards in `.nodeshield-cache/node/`.
- **Real signing certificates** — only if you pass `--sign`. Without them the hooks print `SKIP` and the build still succeeds.

**Not required** (thanks to the WASM-based license validator):

- No Visual Studio Build Tools / MSVC / cmake. The validator is libsodium-wrappers (precompiled WASM), not a native C++ addon.
- No per-target prebuilds. One source tree builds for every target.

Customers run the executable directly. They do not need Node, npm, build tools, or even Internet access. The only requirement on the customer side is that their OS+CPU matches one of the targets you packaged.

---

## Comparison with alternatives

| Approach               | Bundles? | Hides source? | Single file? | Cross-compile? | License gate? |
| ---------------------- | -------- | ------------- | ------------ | -------------- | ------------- |
| `node server.js`       | no       | no            | no           | n/a            | DIY           |
| `pkg` (deprecated)     | yes      | partial       | yes          | yes            | DIY           |
| `nexe`                 | yes      | partial       | yes          | partial        | DIY           |
| `bun build --compile`  | yes      | partial       | yes          | partial        | DIY           |
| Docker image           | n/a      | no            | no (image)   | yes            | DIY           |
| **NodeShield**         | yes      | **yes**       | yes          | yes            | **built-in**  |

Key differences:

- `pkg` is abandoned (Vercel deprecated it 2023). `nexe` is community-maintained but does not obfuscate or compile to bytecode.
- `bun build --compile` produces a single file but does not strip source, does not obfuscate, and provides no license enforcement.
- Docker hides nothing on the disk — anyone with `docker save | tar -x` recovers your source.

NodeShield is purpose-built for the "ship to customer on-prem" case: defense-in-depth (bundle + obfuscate + bytecode + SEA), signed-license enforcement at the runtime, and a build pipeline you can run in CI without GPU / VS Build Tools / Xcode.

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
├── .nodeshield-cache/             # gitignored; per-target node binaries +
│                                  # intermediate bundle/obf artefacts
├── README.md                      # this file
└── USAGE.md                       # deep how-to for real-world deployment
```

---

## Testing

```bash
# Vitest unit tests for the pipeline modules (bundle, obfuscate, bytecode,
# launcher). Currently 10/10 green.
npm --workspace=@nodeshield/cli run test

# Per-phase acceptance — each script can be run independently and times out
# every long operation so it cannot hang the terminal.
bash scripts/test-phase1.sh    # bundle + bytecode pipeline
bash scripts/test-phase2.sh    # obfuscation: zero user-source leaks in app.jsc
bash scripts/test-phase3.sh    # SEA exe: ~85 MB, starts in <1 s
bash scripts/test-phase4.sh    # license-gated startup (valid/missing/tamper/expired)
bash scripts/test-phase5.sh    # host + cross-target linux-arm64 + sign hooks

# Full end-to-end demo — 9 steps from key generation through tamper rejection.
bash scripts/test-e2e.sh
```

On Windows use Git Bash or WSL to run these.

---

## Security recommendations

- **Keep `keys/private.pem` offline.** Preferably on an HSM, YubiKey, or air-gapped build host. The repo's `.gitignore` covers `keys/` but that only protects against accidental commits — losing the file or having it copied off the build host invalidates every license the public key will ever validate.

- **Rotate the keypair per major release.** Embedding a new public key into the binary invalidates every prior license, which is a feature — it lets you cleanly cut over customers when shipping a new major version, and it limits blast radius if the private key is ever suspected of being compromised.

- **Never embed customer-identifying data into the binary itself.** Licenses are per-customer; the binary is not. The customer name flows through the runtime license file, never through the build — keeping `strings <exe> | grep "CustomerName"` clean.

- **Ship license files out-of-band from binaries.** Email the license over a separate channel, or send through a customer portal. Bundling a license with the binary destroys the per-customer revocation property.

- **Treat the binary itself as confidential**, even though it is hardened. Distribute over authenticated channels with at-rest encryption. NodeShield raises the cost of reverse engineering by 1–2 orders of magnitude; it does not make the binary safe to post on a public CDN.

- **Watch the auto-generated `packages/native-license/include/public_key.js`.** It is gitignored on purpose — it changes every time `license init` runs and committing it would just create merge conflicts. The file contains only the public key (hex-encoded) so even a leaked copy is harmless, but freshness matters: an old embed paired with a new private key produces signatures the binary rejects.

- **Set short expiry windows on dev / staging licenses** (30–90 days). Production customer licenses can be longer (1–2 years) but should never be perpetual — a renewal cycle is a forcing function for staying in touch with the customer and an opportunity to ship new binaries.

---

## Known limitations

Read these before going to production. None are blockers, but each shapes how you use NodeShield in practice.

### Build pipeline

- **V8 bytecode preserves string constants in the constant pool.** `bytenode` removes JS source structure but leaves string literals intact at the bytecode level. The obfuscation pass eliminates this by replacing user-source literals with an indexed, RC4-encoded string array before bytecode compilation. As of Phase 2, all sample-app source strings the test probes for return zero hits.

- **Library debug strings still leak after obfuscation.** Express's internal `debug('express:router')` calls and `mime-db`'s MIME type entries survive obfuscation because they live inside third-party packages and the obfuscator does not always encode short library strings. This is library noise, not user IP — the test reports them informationally rather than failing.

- **Stock Node binary strings appear in the SEA exe.** The exe is ~85 MB host Node + ~5 MB protected blob. `strings <exe>` will hit literals from Node's own source — `"Hello, world!"`, `"shutting down"`, common test-fixture names, etc. These are not leaks from your app; they are pre-existing in vanilla Node. Leak-check scripts must restrict their needles to literals unique to user source.

- **Short 4-letter strings randomly match base64 inside vanilla Node.** A naive `strings exe | grep "ACME"` is unreliable because vanilla Node contains large base64-encoded WASM modules and TLS root certs, where a 4-character substring will hit by chance. Use distinctive multi-word needles (e.g. `"ACME Corp"` with the space).

### Application compatibility

- **`require()` of files outside the bundle does not work.** Everything must be reachable from your entry point at build time. Plugins loaded via `require(somePath)` at runtime, or assets resolved via `__dirname`, will not be found inside the SEA. See [USAGE.md](USAGE.md#things-that-dont-work) for workarounds.

- **Native `.node` addons are bundled by reference, not by inlining.** The pipeline bundles the JS, but native dependencies have to be deployed alongside the binary or statically linked into your custom Node build. See [USAGE.md](USAGE.md#projects-with-native-dependencies).

- **`worker_threads` with file paths.** Workers loaded from `new Worker('./worker.js')` paths will not work — the file isn't there. Use `new Worker(code, { eval: true })` or inline the worker.

### Cross-platform

- **Cross-target builds require network access to `nodejs.org/dist`** (one-time, per target — cached afterwards in `.nodeshield-cache/node/`).
- **The host's Node version is locked to the target's Node version.** Upgrading the host's Node forces a rebuild for every target.

### Cryptography

- **The license validator is WASM, not native C++ (deliberate deviation).** The original spec called for a node-gyp / cmake-js native addon. The implementation host lacked MSVC, so the alternative is `libsodium-wrappers` (precompiled WebAssembly Ed25519). Validation still runs in compiled code (WASM bytecode embedded in the SEA blob) and the public key is still baked in at build time. The WASM blob is bundled by esbuild, obfuscated, V8-bytecode-compiled, and stored inside the SEA executable just like everything else. For most threat models this is equivalent or better; if you specifically need a native addon for compliance reasons, the structure is straightforward to swap.

### Other

- **Test scripts are bash.** On Windows, run them via WSL or Git Bash. The CLI itself is fully cross-platform.
- **Production private-key handling is out of scope.** Treat `keys/private.pem` as dev-only and integrate with an HSM or KMS in production.

---

## Implementation notes

Two obfuscator settings that the spec called for had to be disabled to produce working binaries:

- **`selfDefending: true`** — its beautification detector trips when `bytenode` re-serializes the JS to V8 bytecode, hanging the process at startup with no error.
- **`transformObjectKeys: true`** — produces `TypeError: Cannot set properties of undefined` inside Express internals at runtime.

Both deviations are documented inline in `packages/cli/src/pipeline/obfuscate.ts`. The remaining layers (controlFlowFlattening, deadCodeInjection, stringArray + RC4, hex identifiers, bytecode wrapping, SEA) provide robust defense in depth.

The SEA stub uses `Module.createRequire()` rather than the global `require` because Node's SEA mode aliases `require` to `embedderRequire`, which only resolves built-in modules. The stub writes the embedded `app.jsc` asset to a 0600-mode temp file, then requires it through a real filesystem-aware require anchored at that file.

---

## Roadmap

These are not implemented and not required for the current threat model, but are sensible extensions:

- **Online license activation / phone-home.** Useful for revocation and usage tracking, at the cost of an outbound dependency for the customer.
- **Hardware-fingerprint binding.** Raises support burden — be careful. A reasonable middle ground is to bind to MAC address + hostname and allow the customer to request a re-bind through your support channel.
- **Anti-debug beyond `selfDefending`.** Ptrace detection, anti-VM checks, etc. Diminishing returns for most threat models.
- **Native addon Ed25519 validator** (the original spec) for organizations that require non-WASM cryptography for compliance.
- **A GUI installer** for non-technical customers.
- **Built-in updater.** Right now updates are a manual `scp` + `pm2 restart`. A signed-update channel would simplify this for fleets.
