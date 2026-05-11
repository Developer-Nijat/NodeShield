NodeShield Usage Guide — Deploying Your Existing Node.js App

  You currently deploy a Node.js project to a Linux server and run via PM2. Here's how to switch that to a
  NodeShield-protected single executable.

  ---
  One-time setup (on your build machine)

  # Clone/install NodeShield
  cd D:\Projects\TEST\NodeJS\NodeShield_Project
  npm install
  npm run build:cli

  # Generate your signing keypair (do this ONCE per major release).
  # keys/private.pem is gitignored — keep it offline, NEVER commit it.
  node packages/cli/dist/index.js license init

  You now have:
  - keys/private.pem — your secret. Treat it like a TLS private key.
  - keys/public.pem — embedded into every binary you produce.

  ---
  Step 1: Prepare your project

  NodeShield expects a normal Node.js project with a package.json. Most projects work out of the box, but check these:

  1a. Make sure your entry point is set

  // your-app/package.json
  {
    "name": "your-app",
    "main": "src/server.js",   // ← entry point
    "dependencies": { ... }
  }
  Override with --entry <file> if main isn't right.

  1b. Wire in the license check at startup

  Add @nodeshield/native-license as a dependency, then gate startup on it:

  // your-app/src/server.js
  const { validateLicense } = require('@nodeshield/native-license');
  const path = require('path');

  async function bootstrap() {
    const licensePath = process.env.LICENSE
      ? path.resolve(process.env.LICENSE)
      : path.resolve(process.cwd(), 'license.json');

    try {
      const lic = await validateLicense(licensePath);
      console.error(`[your-app] license OK (expires ${lic.expires})`);
    } catch (err) {
      console.error(`[your-app] license invalid: ${err.code}: ${err.message}`);
      process.exit(1);
    }

    // ... your existing app startup goes here
    const app = require('./app');
    app.listen(process.env.PORT || 3000);
  }

  bootstrap();

  Add the dep:
  cd your-app
  npm install /path/to/NodeShield_Project/packages/native-license

  1c. Things NodeShield can't bundle

  - Native .node addons (sqlite3, sharp, bcrypt with native, etc.) — these need to ship next to the exe and be loaded at
   runtime. esbuild marks them external.
  - Dynamic require(variable) — paths computed at runtime can't be statically bundled. Refactor to static requires or
  accept that those modules need to be present alongside the exe.
  - Worker threads / child processes that spawn other JS files — same problem; refactor to inline workers if possible.
  - __dirname / __filename reliant on source layout — after bundling these point inside the exe, not the original
  layout. Use process.cwd() for user-data paths.

  If the project is reasonably modern Express/Fastify with require('./something') style imports, none of this hurts.

  ---
  Step 2: Issue a customer license

  node packages/cli/dist/index.js license generate \
    --customer "ACME Corp" \
    --expires 2027-12-31 \
    --features feature_a,feature_b \
    --out ./customers/acme.lic

  You can issue as many licenses as you want from the same keypair. Each one is ~300 bytes of JSON. Ship via email,
  customer portal, however you normally distribute config files.

  ---
  Step 3: Build the protected executable

  You're deploying to Linux, so target linux-x64 (or linux-arm64 for ARM servers):

  node packages/cli/dist/index.js package /path/to/your-app \
    --out ./release \
    --name your-app \
    --target linux-x64 \
    --obfuscation high

  First run downloads Node linux-x64 (~50 MB) into .nodeshield-cache/; subsequent runs reuse it.

  Output:
  ./release/
  ├── your-app          # ~90-150 MB single executable
  └── README.txt        # customer-facing run instructions

  That's the whole shipping artifact. No node_modules, no source files, no source maps.

  With code signing (optional)

  # Set the env vars first, then add --sign:
  export NODESHIELD_GPG_KEY="dev@yourcompany.com"
  node packages/cli/dist/index.js package /path/to/your-app \
    --out ./release --name your-app --target linux-x64 --sign
  # Produces ./release/your-app + ./release/your-app.sig (GPG detached)

  ---
  Step 4: Deploy to the Linux server

  Replace your current deploy (which copies source + runs npm install) with two files via scp:

  # From your build machine
  scp release/your-app          user@server:/opt/your-app/your-app
  scp customers/acme.lic        user@server:/opt/your-app/license.json
  ssh user@server "chmod +x /opt/your-app/your-app"

  ---
  Step 5: Run under PM2

  Your PM2 ecosystem file becomes much simpler — no npm, no node, no cwd gymnastics:

  // /opt/your-app/ecosystem.config.js
  module.exports = {
    apps: [{
      name: 'your-app',
      script: '/opt/your-app/your-app',     // the executable
      interpreter: 'none',                  // critical — don't run it through node
      cwd: '/opt/your-app',
      env: {
        PORT: 3000,
        HOST: '0.0.0.0',
        LICENSE: '/opt/your-app/license.json',
        NODE_ENV: 'production',
        // ... any other env your app needs
      },
      instances: 1,
      autorestart: true,
      max_memory_restart: '1G',
      error_file: '/var/log/your-app/err.log',
      out_file: '/var/log/your-app/out.log',
      time: true,
    }]
  };

  Start it:
  pm2 start /opt/your-app/ecosystem.config.js
  pm2 save
  pm2 startup           # generates the systemd unit; run the command it prints

  Two things to verify the first time:
  1. pm2 logs your-app should show license OK (expires …) followed by your normal listen log.
  2. If you see license invalid: NOT_FOUND or INVALID_SIGNATURE, fix the path or re-issue the license — the exe won't
  start without a valid one.

  ---
  Day-to-day operations

  ┌──────────────────────────┬──────────────────────────────────────────────────────────────────┐
  │           Task           │                             Command                              │
  ├──────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Restart                  │ pm2 restart your-app                                             │
  ├──────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Logs                     │ pm2 logs your-app                                                │
  ├──────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Stop                     │ pm2 stop your-app                                                │
  ├──────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Update binary            │ scp the new exe, then pm2 restart your-app                       │
  ├──────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Update license (renewal) │ scp new license.json, pm2 restart your-app                       │
  ├──────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Roll back                │ Keep the previous exe with a version suffix, swap with a symlink │
  └──────────────────────────┴──────────────────────────────────────────────────────────────────┘

  Versioned releases:
  # On the server, keep N old versions:
  /opt/your-app/
  ├── your-app -> your-app-1.4.2          # symlink
  ├── your-app-1.4.2
  ├── your-app-1.4.1
  └── license.json

  ---
  Production licensing flow

  1. Per customer: issue one license with their name and expiry. Ship it separately from the binary.
  2. Renewals: generate a new license file before the old one expires, send to the customer, they replace license.json
  and PM2-restart. No new binary needed — the public key in the binary stays the same.
  3. Rotation: when you ship a new major version with a new keypair, all old licenses become invalid. That's the
  feature. Issue fresh licenses with the new private key.
  4. Revocation: NodeShield as built has no online revocation. If you need to invalidate a customer mid-license, you
  must ship them a new binary built from a rotated keypair. (Online phone-home is listed as out-of-scope in the README;
  doable but not built.)
