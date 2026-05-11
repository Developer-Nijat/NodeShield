import * as path from 'path';
import * as fs from 'fs';
import { logger } from '../utils/logger';

// bytenode has no published types
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bytenode = require('bytenode') as {
  compileFile: (opts: {
    filename: string;
    output: string;
    compileAsModule?: boolean;
    electron?: boolean;
  }) => Promise<string> | string;
};

export interface BytecodeOptions {
  inputJs: string;
  outputJsc: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function compileWithRetry(opts: BytecodeOptions): Promise<void> {
  let lastErr: unknown;
  const delays = [0, 100, 250, 500, 1000];
  for (const d of delays) {
    if (d > 0) await delay(d);
    try {
      const result = bytenode.compileFile({
        filename: opts.inputJs,
        output: opts.outputJsc,
        compileAsModule: true,
        electron: false,
      });
      if (typeof (result as Promise<string>).then === 'function') {
        await (result as Promise<string>);
      }
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException).code;
      // Windows AV/file-lock races: EPERM/EBUSY on a freshly-written input.
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') continue;
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function compileBytecode(opts: BytecodeOptions): Promise<{ bytes: number }> {
  if (!fs.existsSync(opts.inputJs)) {
    throw new Error(`Input file not found: ${opts.inputJs}`);
  }
  fs.mkdirSync(path.dirname(opts.outputJsc), { recursive: true });

  logger.info(`compiling bytecode: ${opts.inputJs} → ${opts.outputJsc}`);
  await compileWithRetry(opts);

  if (!fs.existsSync(opts.outputJsc)) {
    throw new Error(`bytenode did not produce output file: ${opts.outputJsc}`);
  }
  const bytes = fs.statSync(opts.outputJsc).size;
  logger.info(`bytecode written: ${bytes} bytes`);
  return { bytes };
}
