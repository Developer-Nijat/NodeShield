import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { bundle } from '../src/pipeline/bundle';

let proj: string;
let out: string;

beforeEach(() => {
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-bundle-proj-'));
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-bundle-out-'));
  fs.writeFileSync(
    path.join(proj, 'a.js'),
    `const b = require('./b'); module.exports = () => b() + 1;`,
  );
  fs.writeFileSync(path.join(proj, 'b.js'), `module.exports = () => 41;`);
});

afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
});

describe('bundle', () => {
  it('produces a single bundled file', async () => {
    const outFile = path.join(out, 'bundle.js');
    const { bytes } = await bundle({
      projectDir: proj,
      entry: path.join(proj, 'a.js'),
      outFile,
    });
    expect(bytes).toBeGreaterThan(0);
    expect(fs.existsSync(outFile)).toBe(true);

    const text = fs.readFileSync(outFile, 'utf8');
    // After bundling, b.js content should be inlined, not required by name.
    expect(text).not.toContain(`require('./b')`);
    expect(text).not.toContain(`require("./b")`);
  });

  it('throws when entry is missing', async () => {
    await expect(
      bundle({
        projectDir: proj,
        entry: path.join(proj, 'does-not-exist.js'),
        outFile: path.join(out, 'bundle.js'),
      }),
    ).rejects.toThrow(/Entry file not found/);
  });
});
