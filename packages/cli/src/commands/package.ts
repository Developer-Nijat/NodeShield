import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { Command } from 'commander';
import { logger } from '../utils/logger';
import { cleanDir } from '../utils/paths';
import { runBuild } from './build';
import { packageSea } from '../pipeline/sea';
import { ObfuscationLevel } from '../pipeline/obfuscate';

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
    .option('-t, --target <platform-arch>', 'Target platform (Phase 5+); defaults to host')
    .option(
      '--obfuscation <level>',
      'Obfuscation level: off, low, high',
      'high',
    )
    .option('--sign', 'Run platform code-signing hook after build (Phase 5+)')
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

export async function runPackage(
  projectDirInput: string,
  opts: PackageOptions,
): Promise<void> {
  if (opts.target && opts.target !== 'host') {
    logger.warn(`--target ${opts.target} is a Phase 5 feature; building for host only`);
  }
  if (opts.sign) {
    logger.warn('--sign is a Phase 5 feature; ignored');
  }

  const outDir = path.resolve(opts.out ?? path.join(process.cwd(), 'release'));
  cleanDir(outDir);

  // Build into a temp dir so the launcher index.js + package.json don't end up
  // alongside the final executable.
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
    });

    // Customer README sits next to the binary. Per spec: only these two files
    // leave our network.
    const exeName = path.basename(seaResult.exePath);
    fs.writeFileSync(
      path.join(outDir, 'README.txt'),
      CUSTOMER_README(appName, exeName),
      'utf8',
    );

    logger.info(`packaging complete: ${seaResult.exePath} (${seaResult.exeBytes} bytes)`);
  } finally {
    try { fs.rmSync(tmpBuildOut, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }
}
