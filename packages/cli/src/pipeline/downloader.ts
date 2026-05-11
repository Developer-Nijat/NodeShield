import * as path from 'path';
import * as fs from 'fs';
import * as https from 'https';
import { run } from '../utils/run';
import { logger } from '../utils/logger';
import {
  PLATFORMS,
  TargetId,
  nodeDownloadUrl,
  nodeInnerPath,
} from './platforms';

export interface FetchOptions {
  version: string;     // Node version, e.g. process.version
  target: TargetId;
  cacheRoot: string;   // typically <repo>/.nodeshield-cache/node
  // When true, skip the actual download and just resolve the cache path.
  offlineOnly?: boolean;
}

export interface FetchResult {
  binPath: string;
  fromCache: boolean;
}

function rangeRequest(
  url: string,
  outFile: string,
  followRedirectsLeft: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (
        res.statusCode &&
        [301, 302, 303, 307, 308].includes(res.statusCode) &&
        res.headers.location
      ) {
        if (followRedirectsLeft <= 0) {
          reject(new Error(`Too many redirects fetching ${url}`));
          return;
        }
        const next = new URL(res.headers.location, url).toString();
        res.resume();
        rangeRequest(next, outFile, followRedirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
        res.resume();
        return;
      }
      const out = fs.createWriteStream(outFile);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(60_000, () => {
      req.destroy(new Error(`Timed out fetching ${url}`));
    });
  });
}

function extractArchive(archivePath: string, intoDir: string): void {
  // System `tar` on Windows 10+, macOS, Linux all understand both tar.gz and
  // zip via -xf with autodetection. On Windows + Git Bash, passing a path
  // like `D:\foo\bar.tar.gz` makes tar interpret `D` as an rsh host name
  // ("Cannot connect to D:"). Avoid that by running tar with cwd=archive's
  // directory and feeding it only the basename.
  fs.mkdirSync(intoDir, { recursive: true });
  const archiveDir = path.dirname(archivePath);
  const archiveBase = path.basename(archivePath);
  const result = run('tar', ['-xf', archiveBase], { cwd: archiveDir });
  if (result.status !== 0) {
    throw new Error(
      `Extraction failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
    );
  }
  // If the archive's directory is different from intoDir (shouldn't be here,
  // but defensively), warn. Currently we extract into the same directory as
  // the archive, which is what nodeInnerPath assumes.
  if (path.resolve(archiveDir) !== path.resolve(intoDir)) {
    throw new Error(
      `Internal: archive must live in intoDir (got archiveDir=${archiveDir}, intoDir=${intoDir})`,
    );
  }
}

export async function fetchNodeBinary(opts: FetchOptions): Promise<FetchResult> {
  const spec = PLATFORMS[opts.target];
  if (!spec) throw new Error(`Unknown target ${opts.target}`);
  const v = opts.version.startsWith('v') ? opts.version.slice(1) : opts.version;

  const targetCacheDir = path.join(opts.cacheRoot, `${v}-${opts.target}`);
  const innerRel = nodeInnerPath(v, spec);
  const binAbs = path.join(targetCacheDir, innerRel);

  if (fs.existsSync(binAbs)) {
    logger.info(`reusing cached node binary: ${binAbs}`);
    return { binPath: binAbs, fromCache: true };
  }

  if (opts.offlineOnly) {
    throw new Error(`Cache miss for ${opts.target} v${v} and offlineOnly=true`);
  }

  const url = nodeDownloadUrl(v, spec);
  fs.mkdirSync(targetCacheDir, { recursive: true });
  const archivePath = path.join(targetCacheDir, `node.${spec.archiveExt}`);

  logger.info(`downloading ${url}`);
  await rangeRequest(url, archivePath, 5);
  const size = fs.statSync(archivePath).size;
  if (size < 1024 * 1024) {
    throw new Error(
      `Downloaded archive is suspiciously small (${size} bytes) — refusing to use it`,
    );
  }
  logger.info(`downloaded ${size} bytes; extracting`);

  extractArchive(archivePath, targetCacheDir);

  if (!fs.existsSync(binAbs)) {
    // Help debugging: list what's inside.
    const sample = fs.readdirSync(targetCacheDir).slice(0, 10).join(', ');
    throw new Error(
      `Expected node binary at ${binAbs} but it is missing.\n` +
        `Top-level entries in ${targetCacheDir}: ${sample}`,
    );
  }
  if (process.platform !== 'win32' && opts.target !== 'win32-x64' && opts.target !== 'win32-arm64') {
    try {
      fs.chmodSync(binAbs, 0o755);
    } catch (_e) {
      /* best-effort */
    }
  }

  return { binPath: binAbs, fromCache: false };
}
