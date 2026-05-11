import * as path from 'path';
import * as fs from 'fs';
import { logger } from '../utils/logger';

// javascript-obfuscator has no exported types we need beyond ObfuscatorOptions.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const JsObfuscator = require('javascript-obfuscator') as {
  obfuscate: (
    source: string,
    options: Record<string, unknown>,
  ) => { getObfuscatedCode(): string };
};

export type ObfuscationLevel = 'off' | 'low' | 'high';

export interface ObfuscateOptions {
  inputJs: string;
  outputJs: string;
  level: ObfuscationLevel;
}

// Settings per spec. debugProtection STAYS FALSE for server apps — enabling
// it freezes the process if devtools attach in prod.
const PRESET_HIGH: Record<string, unknown> = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.6,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.3,
  identifierNamesGenerator: 'hexadecimal',
  numbersToExpressions: true,
  renameGlobals: false,
  // selfDefending is INCOMPATIBLE with bytenode: it inserts a beautification
  // detector that trips when the JS is re-serialised through V8 bytecode and
  // then silently hangs the process at startup. The other layers (control-flow
  // flattening, dead-code injection, stringArray + rc4, bytecode wrapping,
  // SEA in Phase 3+) provide defence in depth without it.
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  // Chunk length 2 so even short data strings (e.g. "Bob", 3 chars) get split
  // and each chunk routed through the encoded string array.
  splitStringsChunkLength: 2,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayCallsTransformThreshold: 1,
  stringArrayEncoding: ['rc4'],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 1,
  // transformObjectKeys breaks Express (and many libs) — it rewrites property
  // assignments in ways the static analyser sometimes mis-orders, producing
  // "Cannot set properties of undefined (setting 'o')" at runtime. The
  // identifier hex-mangle + control-flow flattening already protect against
  // structural reverse-engineering without it.
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  log: false,
  debugProtection: false,
};

const PRESET_LOW: Record<string, unknown> = {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  identifierNamesGenerator: 'hexadecimal',
  numbersToExpressions: false,
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 16,
  stringArray: true,
  stringArrayCallsTransform: false,
  stringArrayEncoding: ['base64'],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.5,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  log: false,
  debugProtection: false,
};

export async function obfuscate(opts: ObfuscateOptions): Promise<{ bytes: number }> {
  if (!fs.existsSync(opts.inputJs)) {
    throw new Error(`Input file not found: ${opts.inputJs}`);
  }
  fs.mkdirSync(path.dirname(opts.outputJs), { recursive: true });

  if (opts.level === 'off') {
    logger.info(`obfuscation off — copying ${opts.inputJs} → ${opts.outputJs}`);
    fs.copyFileSync(opts.inputJs, opts.outputJs);
    return { bytes: fs.statSync(opts.outputJs).size };
  }

  const preset = opts.level === 'high' ? PRESET_HIGH : PRESET_LOW;
  logger.info(`obfuscating (${opts.level}): ${opts.inputJs} → ${opts.outputJs}`);

  const source = fs.readFileSync(opts.inputJs, 'utf8');
  const t0 = Date.now();
  const result = JsObfuscator.obfuscate(source, {
    ...preset,
    // Identifier prefix avoids collisions when multiple bundles are concatenated.
    identifiersPrefix: '_ns_',
    // Never produce a source map, even when input is huge.
    sourceMap: false,
    target: 'node',
  });
  const code = result.getObfuscatedCode();

  // Atomic write + explicit fsync to defeat Windows AV file-lock races on the
  // next reader (bytenode). Write to tmp, fsync, close, rename.
  const tmp = `${opts.outputJs}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, code, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (fs.existsSync(opts.outputJs)) fs.rmSync(opts.outputJs, { force: true });
  fs.renameSync(tmp, opts.outputJs);

  const bytes = fs.statSync(opts.outputJs).size;
  logger.info(`obfuscate complete: ${bytes} bytes in ${Date.now() - t0} ms`);
  return { bytes };
}
