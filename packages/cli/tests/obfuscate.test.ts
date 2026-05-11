import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { obfuscate } from '../src/pipeline/obfuscate';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-obf-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeInput(source: string): { input: string; output: string } {
  const input = path.join(dir, 'input.js');
  const output = path.join(dir, 'output.js');
  fs.writeFileSync(input, source);
  return { input, output };
}

// Build a source string with a recognizable local variable and string literal
// inside a function body. With renameGlobals:false (spec requirement),
// top-level function names are preserved, but locals and strings are not.
function fixture(): string {
  return [
    `function outer() {`,
    `  var leak_local_identifier_abc = 'CANARY_TOP_SECRET_PAYLOAD_xyz';`,
    `  var leak_local_identifier_def = 'ANOTHER_CANARY_q3w4e';`,
    `  return leak_local_identifier_abc + leak_local_identifier_def;`,
    `}`,
    `module.exports = outer;`,
  ].join('\n');
}

describe('obfuscate', () => {
  it('off level: byte-identical copy', async () => {
    const src = `module.exports = function meaningful_name() { return 'hello world'; };\n`;
    const { input, output } = writeInput(src);
    await obfuscate({ inputJs: input, outputJs: output, level: 'off' });
    expect(fs.readFileSync(output, 'utf8')).toBe(src);
  });

  it('high level: local identifiers mangled and string literals encoded', async () => {
    const { input, output } = writeInput(fixture());
    await obfuscate({ inputJs: input, outputJs: output, level: 'high' });

    const out = fs.readFileSync(output, 'utf8');

    // Local identifiers inside a function body must be renamed.
    expect(out).not.toContain('leak_local_identifier_abc');
    expect(out).not.toContain('leak_local_identifier_def');

    // String literals must be encoded into the string array — verbatim must be gone.
    expect(out).not.toContain('CANARY_TOP_SECRET_PAYLOAD_xyz');
    expect(out).not.toContain('ANOTHER_CANARY_q3w4e');

    // The string-array helper pattern (hex-named function returning array of strings)
    // is the signature of javascript-obfuscator with stringArray enabled.
    expect(/_0x[0-9a-f]+/i.test(out)).toBe(true);
    expect(/=\s*\[\s*['"]/.test(out)).toBe(true);
  });

  it('low level: still mangles locals and encodes strings', async () => {
    const { input, output } = writeInput(fixture());
    await obfuscate({ inputJs: input, outputJs: output, level: 'low' });
    const out = fs.readFileSync(output, 'utf8');
    expect(out).not.toContain('leak_local_identifier_abc');
    expect(out).not.toContain('CANARY_TOP_SECRET_PAYLOAD_xyz');
  });

  it('throws on missing input', async () => {
    await expect(
      obfuscate({
        inputJs: path.join(dir, 'nope.js'),
        outputJs: path.join(dir, 'out.js'),
        level: 'high',
      }),
    ).rejects.toThrow(/Input file not found/);
  });
});
