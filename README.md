# NodeShield

**A code-protection pipeline for Node.js applications shipped to on-premises customer servers.**

> Status: Phase 1 (Bundle + V8 Bytecode) complete. Phases 2–5 will be added incrementally.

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

### `nodeshield package <project-dir> [--out <dir>] [--name <appname>] [--target <platform-arch>] [--sign]`

*(Phase 3+)* Wraps a built project into a single native executable via Node SEA.

### `nodeshield license init`

*(Phase 4+)* Generates an Ed25519 keypair under `keys/`. Private key MUST stay on your build server.

### `nodeshield license generate --customer <name> --expires <YYYY-MM-DD> --features <a,b,c> --out <file>`

*(Phase 4+)* Issues a signed license file.

---

## Phase status

| Phase | What it adds | Status |
|-------|--------------|--------|
| 1 | Bundle + V8 bytecode | ✅ |
| 2 | Obfuscation pass | ⏳ |
| 3 | SEA single executable | ⏳ |
| 4 | Native C++ license addon | ⏳ |
| 5 | Multi-platform builds + signing hooks | ⏳ |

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
- **V8 bytecode preserves string constants.** `bytenode` removes the JS source structure (function bodies, variable names, control flow), but **string literals from the source survive in V8's constant pool**. A grep over a `.jsc` for `"/health"`, `"x-powered-by"`, or `"Hello, "` will still hit. This is by design — the bytecode interpreter needs those constants at runtime. **Phase 2's obfuscation pass eliminates the leak** by replacing the literals with an indexed, RC4-encoded string array before bytecode compilation. The Phase 1 test script reports these leaks as informational only and the Phase 2 test promotes them to hard failures.
- **Cross-compilation in Phase 5** depends on having the target-platform Node binaries downloadable and the native addon prebuilt for the target. If a target's prebuilt isn't available, the script will note and skip rather than fail.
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
