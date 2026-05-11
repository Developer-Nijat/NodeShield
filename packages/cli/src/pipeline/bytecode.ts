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

export async function compileBytecode(opts: BytecodeOptions): Promise<{ bytes: number }> {
  if (!fs.existsSync(opts.inputJs)) {
    throw new Error(`Input file not found: ${opts.inputJs}`);
  }
  fs.mkdirSync(path.dirname(opts.outputJsc), { recursive: true });

  logger.info(`compiling bytecode: ${opts.inputJs} → ${opts.outputJsc}`);

  // bytenode.compileFile returns the output path (sync or as a promise depending on version)
  const result = bytenode.compileFile({
    filename: opts.inputJs,
    output: opts.outputJsc,
    compileAsModule: true,
    electron: false,
  });
  // Support both Promise and string return shapes.
  if (typeof (result as Promise<string>).then === 'function') {
    await (result as Promise<string>);
  }

  if (!fs.existsSync(opts.outputJsc)) {
    throw new Error(`bytenode did not produce output file: ${opts.outputJsc}`);
  }
  const bytes = fs.statSync(opts.outputJsc).size;
  logger.info(`bytecode written: ${bytes} bytes`);
  return { bytes };
}
