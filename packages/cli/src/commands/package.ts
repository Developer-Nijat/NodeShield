import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { Command } from 'commander';
import { logger } from '../utils/logger';
import { cleanDir } from '../utils/paths';
import { run } from '../utils/run';
import { runBuild } from './build';
import { packageSea } from '../pipeline/sea';
import { ObfuscationLevel } from '../pipeline/obfuscate';
import { PLATFORMS, TargetId, resolveTarget, isHostTarget } from '../pipeline/platforms';
import { fetchNodeBinary } from '../pipeline/downloader';

export interface PackageOptions {
  out?: string;
  name?: string;
  target?: string;
  obfuscation?: ObfuscationLevel;
  sign?: boolean;
}

export function registerPackageCommand(program: Command): void {
  program
    .command('package')
    .description('Wrap a project into a single native executable via Node SEA')
    .argument('<project-dir>', 'Path to the project to protect')
    .option('-o, --out <dir>', 'Output directory', 'dist')
    .option('-n, --name <appname>', 'Executable name (without extension)')
    .option(
      '-t, --target <platform-arch>',
      'Target: host | linux-x64 | linux-arm64 | darwin-arm64 | win32-x64',
      'host',
    )
    .option(
      '--obfuscation <level>',
      'Obfuscation level: off, low, high',
      'high',
    )
    .option('--sign', 'Run platform code-signing hook after build')
    .action(async (projectDirInput: string, opts: PackageOptions) => {
      try {
        await runPackage(projectDirInput, opts);
      } catch (err) {
        logger.error(`package failed: ${(err as Error).message}`);
        process.exit(1);
      }
    });
}

const CUSTOMER_README = (appName: string, exeName: string): string =>
  `${appName} — protected binary
${'-'.repeat(36 + appName.length)}

This is a single, self-contained executable produced by NodeShield. It bundles
the application, its Node.js runtime, and the dependencies into one file.

Run it directly:

    ./${exeName}

Environment variables you can set:

    PORT   The TCP port to listen on (default 3000)
    HOST   The bind address       (default 127.0.0.1)

A signed license file is required to start. Place it next to the executable
as ./license.json, or point LICENSE=/path/to/license.json before starting:

    LICENSE=./acme.lic ./${exeName}

If the license is missing, tampered with, or expired, the process logs a
diagnostic to stderr and exits 1 without binding to a port.
`;

function repoRoot(): string {
  // From dist/commands/package.js, walk up to monorepo root.
  return path.resolve(__dirname, '..', '..', '..', '..');
}

function signHookScript(target: TargetId): string {
  const root = repoRoot();
  if (target.startsWith('darwin')) return path.join(root, 'scripts', 'sign-macos.sh');
  if (target.startsWith('win32')) return path.join(root, 'scripts', 'sign-windows.sh');
  return path.join(root, 'scripts', 'sign-linux.sh');
}

function runSignHook(target: TargetId, exePath: string): void {
  const hook = signHookScript(target);
  if (!fs.existsSync(hook)) {
    logger.warn(`sign hook not found at ${hook} — skipping`);
    return;
  }
  logger.info(`running sign hook: ${hook} ${exePath}`);
  const result = run('bash', [hook, exePath], { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`sign hook exited ${result.status}`);
  }
}

export async function runPackage(
  projectDirInput: string,
  opts: PackageOptions,
): Promise<void> {
  const target = resolveTarget(opts.target);
  const spec = PLATFORMS[target];

  const outDir = path.resolve(opts.out ?? path.join(process.cwd(), 'release'));
  cleanDir(outDir);

  // Resolve host node binary path. For host target, use the running Node.
  // For cross-target builds, download (or reuse cached) target-specific Node.
  let hostNode: string;
  if (isHostTarget(target)) {
    hostNode = process.execPath;
    logger.info(`target ${target} (host) — using current node: ${hostNode}`);
  } else {
    const cacheRoot = path.join(repoRoot(), '.nodeshield-cache', 'node');
    logger.info(`target ${target} — fetching node binary for cross-build`);
    const fetched = await fetchNodeBinary({
      version: process.version,
      target,
      cacheRoot,
    });
    hostNode = fetched.binPath;
    logger.info(`cross-target node binary: ${hostNode} (${fetched.fromCache ? 'cached' : 'downloaded'})`);
  }

  const tmpBuildOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-pkg-build-'));
  try {
    const buildResult = await runBuild(projectDirInput, {
      out: tmpBuildOut,
      obfuscation: opts.obfuscation,
      skipLauncher: true,
    });

    const appName = opts.name ?? buildResult.appName;

    const seaResult = await packageSea({
      jscPath: buildResult.jscPath,
      cacheDir: buildResult.cacheDir,
      outDir,
      appName,
      hostNodeBinary: hostNode,
      exeExt: spec.exeExt,
      needsMachoSegment: spec.needsMachoSegment,
    });

    const exeName = path.basename(seaResult.exePath);
    fs.writeFileSync(
      path.join(outDir, 'README.txt'),
      CUSTOMER_README(appName, exeName),
      'utf8',
    );

    if (opts.sign) {
      runSignHook(target, seaResult.exePath);
    }

    logger.info(`packaging complete: ${seaResult.exePath} (${seaResult.exeBytes} bytes)`);
  } finally {
    try { fs.rmSync(tmpBuildOut, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }
}
