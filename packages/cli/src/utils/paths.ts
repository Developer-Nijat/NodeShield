import * as path from 'path';
import * as fs from 'fs';

export function resolveProjectDir(input: string): string {
  const abs = path.resolve(input);
  if (!fs.existsSync(abs)) {
    throw new Error(`Project directory does not exist: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (!stat.isDirectory()) {
    throw new Error(`Project path is not a directory: ${abs}`);
  }
  return abs;
}

export function readProjectPackageJson(projectDir: string): {
  name?: string;
  main?: string;
  dependencies?: Record<string, string>;
  raw: unknown;
} {
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`No package.json in project directory: ${projectDir}`);
  }
  const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return {
    name: typeof raw.name === 'string' ? raw.name : undefined,
    main: typeof raw.main === 'string' ? raw.main : undefined,
    dependencies:
      raw.dependencies && typeof raw.dependencies === 'object'
        ? (raw.dependencies as Record<string, string>)
        : undefined,
    raw,
  };
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function cleanDir(dir: string): void {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(dir, { recursive: true });
}
