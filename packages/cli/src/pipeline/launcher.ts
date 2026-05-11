import * as path from 'path';
import * as fs from 'fs';

export interface LauncherOptions {
  outDir: string;
  jscFileName: string;
  appName: string;
  appVersion: string;
}

const LAUNCHER_SOURCE = `'use strict';
require('bytenode');
require('./__JSC__');
`;

export function writeLauncher(opts: LauncherOptions): {
  launcherPath: string;
  launcherBytes: number;
  packageJsonPath: string;
} {
  fs.mkdirSync(opts.outDir, { recursive: true });

  const launcherPath = path.join(opts.outDir, 'index.js');
  const source = LAUNCHER_SOURCE.replace('__JSC__', opts.jscFileName);
  fs.writeFileSync(launcherPath, source, 'utf8');

  const packageJson = {
    name: opts.appName,
    version: opts.appVersion,
    private: true,
    main: 'index.js',
    scripts: {
      start: 'node index.js',
    },
    dependencies: {
      bytenode: '^1.5.7',
    },
  };
  const packageJsonPath = path.join(opts.outDir, 'package.json');
  fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n', 'utf8');

  return {
    launcherPath,
    launcherBytes: fs.statSync(launcherPath).size,
    packageJsonPath,
  };
}
