import * as path from 'path';
import * as fs from 'fs';
import { Command } from 'commander';
import { logger } from '../utils/logger';
import { resolveProjectDir, readProjectPackageJson, cleanDir, ensureDir } from '../utils/paths';
import { bundle } from '../pipeline/bundle';
import { obfuscate, ObfuscationLevel } from '../pipeline/obfuscate';
import { compileBytecode } from '../pipeline/bytecode';
import { writeLauncher } from '../pipeline/launcher';
import { embedPublicKey } from '../license/embed';

export interface BuildOptions {
  out?: string;
  entry?: string;
  obfuscation?: ObfuscationLevel;
  // When true, the launcher index.js + package.json are NOT written. Used by
  // `nodeshield package`, which only needs the .jsc and consumes it directly.
  skipLauncher?: boolean;
}

export interface BuildResult {
  projectDir: string;
  outDir: string;
  cacheDir: string;
  jscPath: string;
  appName: string;
  launcherPath?: string;
}

function parseLevel(input: string | undefined): ObfuscationLevel {
  const v = (input ?? 'high').toLowerCase();
  if (v === 'off' || v === 'low' || v === 'high') return v;
  throw new Error(`Invalid --obfuscation value: ${input} (expected off|low|high)`);
}

export function registerBuildCommand(program: Command): void {
  program
    .command('build')
    .description('Bundle a Node.js project and compile it to V8 bytecode')
    .argument('<project-dir>', 'Path to the project to protect')
    .option('-o, --out <dir>', 'Output directory', 'dist')
    .option('-e, --entry <file>', 'Override entry file (defaults to package.json main)')
    .option(
      '--obfuscation <level>',
      'Obfuscation level: off, low, high',
      'high',
    )
    .action(async (projectDirInput: string, opts: BuildOptions) => {
      try {
        await runBuild(projectDirInput, opts);
      } catch (err) {
        logger.error(`build failed: ${(err as Error).message}`);
        process.exit(1);
      }
    });
}

export async function runBuild(
  projectDirInput: string,
  opts: BuildOptions,
): Promise<BuildResult> {
  const projectDir = resolveProjectDir(projectDirInput);
  const pkg = readProjectPackageJson(projectDir);

  const entryRel = opts.entry ?? pkg.main ?? 'index.js';
  const entryAbs = path.resolve(projectDir, entryRel);
  if (!fs.existsSync(entryAbs)) {
    throw new Error(`Entry not found: ${entryAbs}`);
  }

  const outDir = path.resolve(opts.out ?? path.join(projectDir, 'dist-protected'));
  cleanDir(outDir);

  const cacheDir = path.join(projectDir, '.nodeshield-cache');
  ensureDir(cacheDir);

  const level = parseLevel(opts.obfuscation);

  logger.info(`project:     ${projectDir}`);
  logger.info(`entry:       ${entryAbs}`);
  logger.info(`out:         ${outDir}`);
  logger.info(`obfuscation: ${level}`);

  // Step 0: refresh the embedded public key from keys/public.pem if present.
  // Skipped silently when keys haven't been initialized yet (Phase 1-3 use
  // cases that don't exercise licensing).
  const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
  const pubPem = path.join(repoRoot, 'keys', 'public.pem');
  if (fs.existsSync(pubPem)) {
    await embedPublicKey(repoRoot, pubPem);
  }

  // Step 1: bundle
  const bundlePath = path.join(cacheDir, 'bundle.js');
  await bundle({
    projectDir,
    entry: entryAbs,
    outFile: bundlePath,
  });

  // Step 1.5: obfuscate. Write to .nodeshield-cache so dev can inspect.
  const obfPath = path.join(cacheDir, 'bundle.obf.js');
  await obfuscate({
    inputJs: bundlePath,
    outputJs: obfPath,
    level,
  });
  const inputForBytecode = obfPath;

  // Step 2: bytecode
  const jscPath = path.join(outDir, 'app.jsc');
  await compileBytecode({
    inputJs: inputForBytecode,
    outputJsc: jscPath,
  });

  const appName = pkg.name ? pkg.name.replace(/^@[^/]+\//, '') : 'app';

  // Step 3: launcher (skipped by `package`)
  let launcherPath: string | undefined;
  if (!opts.skipLauncher) {
    const launcher = writeLauncher({
      outDir,
      jscFileName: 'app.jsc',
      appName,
      appVersion: '0.0.0',
    });
    launcherPath = launcher.launcherPath;
    logger.info(`launcher:    ${launcher.launcherPath} (${launcher.launcherBytes} bytes)`);
  }

  logger.info(`bytecode:    ${jscPath}`);
  logger.info('build complete');

  return { projectDir, outDir, cacheDir, jscPath, appName, launcherPath };
}
