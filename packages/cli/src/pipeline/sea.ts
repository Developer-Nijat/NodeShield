import * as path from 'path';
import * as fs from 'fs';
import * as esbuild from 'esbuild';
import { logger } from '../utils/logger';
import { run } from '../utils/run';

// The canonical SEA fuse sentinel postject needs to find inside the host node
// binary. Stable across Node 20+ — published in nodejs/node docs.
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

// The stub bundled into the SEA. It reads the embedded `app.jsc` asset,
// drops it onto a temp file with 0600 perms, and requires it through a
// createRequire-bound require (the SEA global require is embedderRequire,
// which only resolves built-in modules — it cannot load files from disk).
// bytenode's source is inlined by esbuild, so requiring it works directly.
const SEA_STUB_SOURCE = `'use strict';
const sea = require('node:sea');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');

// bytenode is inlined by esbuild at SEA-stub build time, so this require call
// is resolved into the bundle itself — not through embedderRequire.
require('bytenode');

(function bootstrap() {
  if (!sea.isSea()) {
    throw new Error('Not running inside a SEA-wrapped executable');
  }
  const ab = sea.getAsset('app.jsc');
  const buf = Buffer.from(ab);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-sea-'));
  const tmpJsc = path.join(tmpDir, 'app.jsc');
  fs.writeFileSync(tmpJsc, buf, { mode: 0o600 });

  const cleanup = function () {
    try { fs.unlinkSync(tmpJsc); } catch (_e) {}
    try { fs.rmdirSync(tmpDir); } catch (_e) {}
  };
  process.on('exit', cleanup);
  process.on('SIGINT', function () { cleanup(); process.exit(130); });
  process.on('SIGTERM', function () { cleanup(); process.exit(143); });

  // createRequire gives us a real filesystem-aware require. We anchor it at
  // the temp .jsc so relative resolution makes sense.
  const externalRequire = Module.createRequire(tmpJsc);
  externalRequire(tmpJsc);
})();
`;

export interface SeaPackageOptions {
  jscPath: string;
  cacheDir: string;
  outDir: string;
  appName: string;
  // Path to the Node binary to wrap. Defaults to process.execPath (host).
  // For cross-target builds, the downloader provides the path to the
  // already-extracted target Node.
  hostNodeBinary?: string;
  // Filename extension of the output executable, e.g. '.exe' on Windows.
  // Defaults to '' on POSIX, '.exe' on Windows.
  exeExt?: string;
  // postject macOS Mach-O segment name flag. Only needed for darwin targets.
  needsMachoSegment?: boolean;
}

export interface SeaPackageResult {
  exePath: string;
  exeBytes: number;
  blobBytes: number;
  stubBundleBytes: number;
}

function getExeName(appName: string, ext: string): string {
  return `${appName}${ext}`;
}

function postjectArgs(
  exePath: string,
  blobPath: string,
  needsMachoSegment: boolean,
): string[] {
  const args = [
    exePath,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse',
    SEA_FUSE,
  ];
  if (needsMachoSegment) {
    args.push('--macho-segment-name', 'NODE_SEA');
  }
  return args;
}

export async function packageSea(opts: SeaPackageOptions): Promise<SeaPackageResult> {
  fs.mkdirSync(opts.outDir, { recursive: true });
  fs.mkdirSync(opts.cacheDir, { recursive: true });

  // 1. Write the SEA stub source.
  const stubSrcPath = path.join(opts.cacheDir, 'sea-stub.src.js');
  fs.writeFileSync(stubSrcPath, SEA_STUB_SOURCE, 'utf8');
  logger.info(`sea stub written: ${stubSrcPath}`);

  // 2. Bundle the stub. Bytenode gets inlined; Node built-ins stay external.
  const stubBundlePath = path.join(opts.cacheDir, 'sea-stub.bundled.js');
  logger.info('bundling SEA stub (with bytenode)');
  // The cacheDir lives in the customer project, where bytenode is not
  // installed. Anchor esbuild's module resolution at the CLI's own
  // node_modules so bytenode (a NodeShield dependency) can be inlined.
  const bytenodePkg = require.resolve('bytenode/package.json');
  // dirname(.../node_modules/bytenode/package.json) -> .../node_modules/bytenode
  // up one level -> .../node_modules (esbuild's nodePaths entry)
  const cliNodeModules = path.resolve(path.dirname(bytenodePkg), '..');
  const bundleResult = await esbuild.build({
    entryPoints: [stubSrcPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    outfile: stubBundlePath,
    nodePaths: [cliNodeModules],
    // Built-ins are external (Node provides them); we do not list bytenode
    // here so esbuild bundles its source into the stub. `electron` is a
    // conditional require inside bytenode that we never hit at runtime — mark
    // it external so esbuild doesn't fail trying to resolve it.
    external: ['node:sea', 'electron'],
    logLevel: 'silent',
  });
  if (bundleResult.errors.length > 0) {
    throw new Error(`esbuild reported ${bundleResult.errors.length} error(s) bundling SEA stub`);
  }
  const stubBundleBytes = fs.statSync(stubBundlePath).size;
  logger.info(`sea stub bundle: ${stubBundleBytes} bytes`);

  // 3. Write sea-config.json.
  const blobPath = path.join(opts.cacheDir, 'sea-prep.blob');
  const seaConfigPath = path.join(opts.cacheDir, 'sea-config.json');
  const seaConfig = {
    main: stubBundlePath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: true,
    assets: {
      'app.jsc': opts.jscPath,
    },
  };
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  // 4. Generate the SEA blob. Use the running node as the generator.
  logger.info('generating SEA blob');
  const gen = run(process.execPath, [
    '--experimental-sea-config',
    seaConfigPath,
  ]);
  if (gen.status !== 0) {
    throw new Error(
      `SEA blob generation failed (exit ${gen.status}):\n${gen.stderr || gen.stdout}`,
    );
  }
  if (!fs.existsSync(blobPath)) {
    throw new Error(`SEA blob not produced at ${blobPath}`);
  }
  const blobBytes = fs.statSync(blobPath).size;
  logger.info(`sea blob: ${blobBytes} bytes`);

  // 5. Copy the target node binary as the output executable.
  const hostNode = opts.hostNodeBinary ?? process.execPath;
  const exeExt =
    opts.exeExt !== undefined
      ? opts.exeExt
      : process.platform === 'win32'
        ? '.exe'
        : '';
  const exeName = getExeName(opts.appName, exeExt);
  const exePath = path.join(opts.outDir, exeName);
  fs.copyFileSync(hostNode, exePath);
  if (!exeExt) {
    try {
      fs.chmodSync(exePath, 0o755);
    } catch (_e) {
      /* best-effort on Windows */
    }
  }
  logger.info(`copied node binary from ${hostNode} → ${exePath}`);

  // 6. Inject the blob with postject.
  const postjectBin = resolvePostjectBin();
  const needsMachoSegment =
    opts.needsMachoSegment !== undefined
      ? opts.needsMachoSegment
      : process.platform === 'darwin';
  logger.info(`postject: injecting blob (macho-segment=${needsMachoSegment})`);
  const inject = run(
    process.execPath,
    [postjectBin, ...postjectArgs(exePath, blobPath, needsMachoSegment)],
    { cwd: opts.outDir },
  );
  if (inject.status !== 0) {
    throw new Error(
      `postject failed (exit ${inject.status}):\n${inject.stderr || inject.stdout}`,
    );
  }

  const exeBytes = fs.statSync(exePath).size;
  logger.info(`executable: ${exePath} (${exeBytes} bytes)`);

  return { exePath, exeBytes, blobBytes, stubBundleBytes };
}

function resolvePostjectBin(): string {
  // postject ships its CLI in dist/cli.js. The package is installed at the
  // CLI workspace level (or hoisted at the monorepo root).
  const candidates = [
    require.resolve('postject/dist/cli.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not resolve postject CLI binary');
}
