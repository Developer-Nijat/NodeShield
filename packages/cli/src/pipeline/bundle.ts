import * as path from 'path';
import * as fs from 'fs';
import * as esbuild from 'esbuild';
import { logger } from '../utils/logger';

export interface BundleOptions {
  projectDir: string;
  entry: string;
  outFile: string;
  externals?: string[];
}

// Native modules and Node built-ins that should never be bundled.
const ALWAYS_EXTERNAL = new Set<string>([
  'bytenode',
  'fsevents',
]);

export async function bundle(opts: BundleOptions): Promise<{ bytes: number }> {
  if (!fs.existsSync(opts.entry)) {
    throw new Error(`Entry file not found: ${opts.entry}`);
  }
  fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });

  const externals = Array.from(new Set([...(opts.externals ?? []), ...ALWAYS_EXTERNAL]));

  logger.info(`bundling ${path.relative(opts.projectDir, opts.entry)} → ${opts.outFile}`);

  const result = await esbuild.build({
    entryPoints: [opts.entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    treeShaking: true,
    outfile: opts.outFile,
    absWorkingDir: opts.projectDir,
    external: externals,
    logLevel: 'silent',
    metafile: false,
  });

  if (result.errors.length > 0) {
    throw new Error(`esbuild reported ${result.errors.length} error(s)`);
  }
  const bytes = fs.statSync(opts.outFile).size;
  logger.info(`bundle written: ${bytes} bytes`);
  return { bytes };
}
