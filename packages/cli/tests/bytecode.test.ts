import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { compileBytecode } from '../src/pipeline/bytecode';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-bytecode-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('compileBytecode', () => {
  it('produces a binary .jsc whose JS source structure is gone', async () => {
    const inputJs = path.join(dir, 'input.js');
    const outputJsc = path.join(dir, 'output.jsc');
    const sourceText = `module.exports = function exfilSecretBusinessLogic() { var unique_marker_x9k = 41; return unique_marker_x9k + 1; };`;
    fs.writeFileSync(inputJs, sourceText);

    await compileBytecode({ inputJs, outputJsc });
    expect(fs.existsSync(outputJsc)).toBe(true);

    const buf = fs.readFileSync(outputJsc);
    // Must contain non-printable bytes — i.e. it isn't plain JS source.
    let nonPrintable = 0;
    for (const b of buf) {
      if (b < 0x09 || (b > 0x0d && b < 0x20)) nonPrintable++;
    }
    expect(nonPrintable).toBeGreaterThan(8);

    // The full JS source line should not survive verbatim.
    expect(buf.includes(Buffer.from(sourceText, 'utf8'))).toBe(false);

    // Specifically the function-declaration syntax should be gone.
    expect(buf.includes(Buffer.from('module.exports = function', 'utf8'))).toBe(false);
  });

  it('throws when input is missing', async () => {
    await expect(
      compileBytecode({
        inputJs: path.join(dir, 'missing.js'),
        outputJsc: path.join(dir, 'out.jsc'),
      }),
    ).rejects.toThrow(/Input file not found/);
  });
});
