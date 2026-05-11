import * as fs from 'fs';
import * as path from 'path';
import sodium from 'libsodium-wrappers';
import { readPrivateKey } from './keys';
import { canonicalize } from './canonical';
import { logger } from '../utils/logger';

export interface LicensePayload {
  customer: string;
  expires: string;          // YYYY-MM-DD (ISO-8601 date)
  features: string[];
  issued: string;           // RFC-3339 timestamp
}

export interface LicenseFile {
  payload: LicensePayload;
  signature: string;        // base64
}

export interface GenerateOptions {
  privateKeyPath: string;
  customer: string;
  expires: string;
  features: string[];
  outPath: string;
}

function validateDateYmd(s: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new Error(`expires must be in YYYY-MM-DD format, got "${s}"`);
  }
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) {
    throw new Error(`expires "${s}" is not a valid calendar date`);
  }
}

export async function generateLicense(opts: GenerateOptions): Promise<LicenseFile> {
  validateDateYmd(opts.expires);
  if (!opts.customer || !opts.customer.trim()) {
    throw new Error('customer name is required');
  }

  await sodium.ready;
  const privKey = await readPrivateKey(opts.privateKeyPath);

  const payload: LicensePayload = {
    customer: opts.customer,
    expires: opts.expires,
    features: [...opts.features].sort(),
    issued: new Date().toISOString(),
  };
  const canonical = canonicalize(payload);
  const msg = new TextEncoder().encode(canonical);
  const sig = sodium.crypto_sign_detached(msg, privKey);
  const signature = Buffer.from(sig).toString('base64');

  const license: LicenseFile = { payload, signature };

  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
  fs.writeFileSync(opts.outPath, JSON.stringify(license, null, 2) + '\n', 'utf8');
  logger.info(`license issued: ${opts.outPath}`);
  logger.info(`  customer: ${payload.customer}`);
  logger.info(`  expires:  ${payload.expires}`);
  logger.info(`  features: ${payload.features.join(',') || '(none)'}`);

  return license;
}
