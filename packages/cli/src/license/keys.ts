import * as fs from 'fs';
import * as path from 'path';
import sodium from 'libsodium-wrappers';
import { logger } from '../utils/logger';

const PRIVATE_PEM_LABEL = 'NODESHIELD ED25519 PRIVATE KEY';
const PUBLIC_PEM_LABEL = 'NODESHIELD ED25519 PUBLIC KEY';

export interface Keypair {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
}

export interface InitResult {
  privatePath: string;
  publicPath: string;
  publicKeyHex: string;
}

function pemEncode(label: string, bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString('base64');
  const chunks = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${label}-----\n${chunks.join('\n')}\n-----END ${label}-----\n`;
}

function pemDecode(text: string, expectedLabel: string): Uint8Array {
  const re = new RegExp(
    `-----BEGIN ${expectedLabel}-----\\s*([\\s\\S]*?)\\s*-----END ${expectedLabel}-----`,
  );
  const m = text.match(re);
  if (!m) throw new Error(`PEM with label "${expectedLabel}" not found`);
  return new Uint8Array(Buffer.from(m[1].replace(/\s+/g, ''), 'base64'));
}

export async function initKeypair(keysDir: string): Promise<InitResult> {
  await sodium.ready;
  fs.mkdirSync(keysDir, { recursive: true });

  const privPath = path.join(keysDir, 'private.pem');
  const pubPath = path.join(keysDir, 'public.pem');
  if (fs.existsSync(privPath) || fs.existsSync(pubPath)) {
    throw new Error(
      `Refusing to overwrite existing key material in ${keysDir}. ` +
        `Delete keys/private.pem and keys/public.pem first if you really mean to rotate.`,
    );
  }

  const kp = sodium.crypto_sign_keypair();
  fs.writeFileSync(privPath, pemEncode(PRIVATE_PEM_LABEL, kp.privateKey), { mode: 0o600 });
  fs.writeFileSync(pubPath, pemEncode(PUBLIC_PEM_LABEL, kp.publicKey), 'utf8');

  const publicKeyHex = Buffer.from(kp.publicKey).toString('hex');

  logger.warn('==============================================================');
  logger.warn('   ED25519 KEYPAIR GENERATED');
  logger.warn(`   private: ${privPath}  (KEEP OFFLINE, gitignored)`);
  logger.warn(`   public:  ${pubPath}`);
  logger.warn('   The public key will be embedded into the native-license');
  logger.warn('   module the next time you run `nodeshield build` or `package`.');
  logger.warn('==============================================================');

  return { privatePath: privPath, publicPath: pubPath, publicKeyHex };
}

export async function readPrivateKey(privPath: string): Promise<Uint8Array> {
  await sodium.ready;
  const text = fs.readFileSync(privPath, 'utf8');
  return pemDecode(text, PRIVATE_PEM_LABEL);
}

export async function readPublicKey(pubPath: string): Promise<Uint8Array> {
  await sodium.ready;
  const text = fs.readFileSync(pubPath, 'utf8');
  return pemDecode(text, PUBLIC_PEM_LABEL);
}
