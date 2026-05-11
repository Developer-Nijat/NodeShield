import * as fs from 'fs';
import sodium from 'libsodium-wrappers';
import { canonicalize } from './canonical';
import { readPublicKey } from './keys';

export interface VerifyOptions {
  licensePath: string;
  publicKey: Uint8Array;     // 32-byte Ed25519 public key
  now?: Date;                // for testing; defaults to system time
}

export interface VerifyResult {
  customer: string;
  expires: string;
  features: string[];
  issued: string;
}

export class LicenseError extends Error {
  readonly code:
    | 'NOT_FOUND'
    | 'INVALID_JSON'
    | 'INVALID_SHAPE'
    | 'INVALID_SIGNATURE'
    | 'EXPIRED';
  constructor(code: LicenseError['code'], message: string) {
    super(message);
    this.code = code;
    this.name = 'LicenseError';
  }
}

export async function verifyLicense(opts: VerifyOptions): Promise<VerifyResult> {
  if (!fs.existsSync(opts.licensePath)) {
    throw new LicenseError('NOT_FOUND', `license file not found: ${opts.licensePath}`);
  }

  let raw: string;
  let parsed: unknown;
  try {
    raw = fs.readFileSync(opts.licensePath, 'utf8');
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new LicenseError(
      'INVALID_JSON',
      `license file is not valid JSON: ${(err as Error).message}`,
    );
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('payload' in parsed) ||
    !('signature' in parsed)
  ) {
    throw new LicenseError(
      'INVALID_SHAPE',
      'license file is missing "payload" or "signature"',
    );
  }
  const license = parsed as { payload: unknown; signature: unknown };
  if (typeof license.signature !== 'string') {
    throw new LicenseError('INVALID_SHAPE', 'license.signature must be a base64 string');
  }
  const payload = license.payload;
  if (
    !payload ||
    typeof payload !== 'object' ||
    typeof (payload as Record<string, unknown>).customer !== 'string' ||
    typeof (payload as Record<string, unknown>).expires !== 'string' ||
    !Array.isArray((payload as Record<string, unknown>).features) ||
    typeof (payload as Record<string, unknown>).issued !== 'string'
  ) {
    throw new LicenseError(
      'INVALID_SHAPE',
      'license.payload must have {customer, expires, features[], issued}',
    );
  }

  const canonical = canonicalize(payload);
  const msg = new TextEncoder().encode(canonical);
  const sig = new Uint8Array(Buffer.from(license.signature, 'base64'));
  if (sig.length !== sodium.crypto_sign_BYTES) {
    throw new LicenseError(
      'INVALID_SIGNATURE',
      `signature has wrong length: ${sig.length} != ${sodium.crypto_sign_BYTES}`,
    );
  }
  if (opts.publicKey.length !== sodium.crypto_sign_PUBLICKEYBYTES) {
    throw new LicenseError(
      'INVALID_SIGNATURE',
      `public key has wrong length: ${opts.publicKey.length}`,
    );
  }

  await sodium.ready;
  const ok = sodium.crypto_sign_verify_detached(sig, msg, opts.publicKey);
  if (!ok) {
    throw new LicenseError('INVALID_SIGNATURE', 'invalid license signature');
  }

  const p = payload as { customer: string; expires: string; features: string[]; issued: string };

  const now = opts.now ?? new Date();
  // expires is YYYY-MM-DD; treat the whole day as valid (UTC).
  const expiresEnd = new Date(p.expires + 'T23:59:59Z');
  if (Number.isNaN(expiresEnd.getTime())) {
    throw new LicenseError('INVALID_SHAPE', `expires "${p.expires}" is not a calendar date`);
  }
  const SKEW_MS = 5 * 60 * 1000; // small clock-skew tolerance
  if (now.getTime() - SKEW_MS > expiresEnd.getTime()) {
    throw new LicenseError('EXPIRED', `license expired on ${p.expires}`);
  }

  return {
    customer: p.customer,
    expires: p.expires,
    features: p.features,
    issued: p.issued,
  };
}

export async function verifyWithPemPath(
  licensePath: string,
  publicPemPath: string,
): Promise<VerifyResult> {
  const publicKey = await readPublicKey(publicPemPath);
  return verifyLicense({ licensePath, publicKey });
}
