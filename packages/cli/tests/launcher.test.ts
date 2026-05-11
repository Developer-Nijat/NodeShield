import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeLauncher } from '../src/pipeline/launcher';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-launcher-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('writeLauncher', () => {
  it('writes a tiny launcher that requires the .jsc', () => {
    const result = writeLauncher({
      outDir: tmp,
      jscFileName: 'app.jsc',
      appName: 'sample',
      appVersion: '1.2.3',
    });

    const launcher = fs.readFileSync(result.launcherPath, 'utf8');
    expect(launcher).toContain(`require('bytenode')`);
    expect(launcher).toContain(`require('./app.jsc')`);
    expect(result.launcherBytes).toBeLessThan(200);
  });

  it('writes a package.json with bytenode as only dep', () => {
    const result = writeLauncher({
      outDir: tmp,
      jscFileName: 'app.jsc',
      appName: 'sample',
      appVersion: '1.2.3',
    });
    const pkg = JSON.parse(fs.readFileSync(result.packageJsonPath, 'utf8'));
    expect(pkg.name).toBe('sample');
    expect(pkg.version).toBe('1.2.3');
    expect(pkg.main).toBe('index.js');
    expect(Object.keys(pkg.dependencies)).toEqual(['bytenode']);
  });
});
