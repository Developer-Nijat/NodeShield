import * as path from 'path';
import * as fs from 'fs';
import { Command } from 'commander';
import { logger } from '../utils/logger';
import { resolveProjectDir, readProjectPackageJson, cleanDir, ensureDir } from '../utils/paths';
import { bundle } from '../pipeline/bundle';
import { compileBytecode } from '../pipeline/bytecode';
import { writeLauncher } from '../pipeline/launcher';

export interface BuildOptions {
  out?: string;
  entry?: string;
  obfuscation?: 'off' | 'low' | 'high';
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
      'Obfuscation level: off, low, high (Phase 2+)',
      'off',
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

export async function runBuild(projectDirInput: string, opts: BuildOptions): Promise<void> {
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

  logger.info(`project:   ${projectDir}`);
  logger.info(`entry:     ${entryAbs}`);
  logger.info(`out:       ${outDir}`);
  logger.info(`obfuscation: ${opts.obfuscation ?? 'off'}`);

  // Step 1: bundle
  const bundlePath = path.join(cacheDir, 'bundle.js');
  await bundle({
    projectDir,
    entry: entryAbs,
    outFile: bundlePath,
  });

  // Phase 2 will insert obfuscation here. For Phase 1, we pass bundle straight to bytecode.
  const inputForBytecode = bundlePath;

  // Step 2: bytecode
  const jscPath = path.join(outDir, 'app.jsc');
  await compileBytecode({
    inputJs: inputForBytecode,
    outputJsc: jscPath,
  });

  // Step 3: launcher
  const appName = pkg.name ? pkg.name.replace(/^@[^/]+\//, '') : 'app';
  const launcher = writeLauncher({
    outDir,
    jscFileName: 'app.jsc',
    appName,
    appVersion: '0.0.0',
  });

  logger.info(`launcher:    ${launcher.launcherPath} (${launcher.launcherBytes} bytes)`);
  logger.info(`bytecode:    ${jscPath}`);
  logger.info('build complete');
}
