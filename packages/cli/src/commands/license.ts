import * as path from 'path';
import { Command } from 'commander';
import { logger } from '../utils/logger';
import { initKeypair } from '../license/keys';
import { generateLicense } from '../license/sign';
import { verifyWithPemPath, LicenseError } from '../license/verify';
import { embedPublicKey } from '../license/embed';

interface GenerateOpts {
  customer: string;
  expires: string;
  features?: string;
  out: string;
  privateKey?: string;
}

interface VerifyOpts {
  license: string;
  publicKey?: string;
}

function repoRoot(): string {
  // From dist/commands/license.js, walk up to monorepo root.
  return path.resolve(__dirname, '..', '..', '..', '..');
}

function defaultPrivatePem(): string {
  return path.join(repoRoot(), 'keys', 'private.pem');
}

function defaultPublicPem(): string {
  return path.join(repoRoot(), 'keys', 'public.pem');
}

export function registerLicenseCommand(program: Command): void {
  const license = program
    .command('license')
    .description('License management (key generation, signing, verification)');

  license
    .command('init')
    .description('Generate an Ed25519 keypair under ./keys/')
    .option('--keys-dir <dir>', 'Keys directory', path.join(repoRoot(), 'keys'))
    .action(async (opts: { keysDir: string }) => {
      try {
        const result = await initKeypair(opts.keysDir);
        // Embed immediately so the next build picks up the new public key.
        await embedPublicKey(repoRoot(), result.publicPath);
      } catch (err) {
        logger.error(`license init failed: ${(err as Error).message}`);
        process.exit(1);
      }
    });

  license
    .command('generate')
    .description('Issue a signed license file')
    .requiredOption('--customer <name>', 'Customer name')
    .requiredOption('--expires <YYYY-MM-DD>', 'Expiry date')
    .option('--features <list>', 'Comma-separated feature flags', '')
    .requiredOption('--out <file>', 'Output license file path')
    .option('--private-key <pem>', 'Private key PEM path', defaultPrivatePem())
    .action(async (opts: GenerateOpts) => {
      try {
        const features = (opts.features ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        await generateLicense({
          privateKeyPath: opts.privateKey ?? defaultPrivatePem(),
          customer: opts.customer,
          expires: opts.expires,
          features,
          outPath: opts.out,
        });
      } catch (err) {
        logger.error(`license generate failed: ${(err as Error).message}`);
        process.exit(1);
      }
    });

  license
    .command('verify')
    .description('Verify a license file (JS-side, for testing)')
    .requiredOption('--license <file>', 'License file path')
    .option('--public-key <pem>', 'Public key PEM path', defaultPublicPem())
    .action(async (opts: VerifyOpts) => {
      try {
        const result = await verifyWithPemPath(
          opts.license,
          opts.publicKey ?? defaultPublicPem(),
        );
        logger.info(`license OK — customer: ${result.customer}, expires: ${result.expires}`);
      } catch (err) {
        if (err instanceof LicenseError) {
          logger.error(`license invalid (${err.code}): ${err.message}`);
        } else {
          logger.error(`license verify failed: ${(err as Error).message}`);
        }
        process.exit(1);
      }
    });

  license
    .command('embed')
    .description('Embed the current public key into the native-license module')
    .option('--public-key <pem>', 'Public key PEM path', defaultPublicPem())
    .action(async (opts: { publicKey: string }) => {
      try {
        await embedPublicKey(repoRoot(), opts.publicKey);
      } catch (err) {
        logger.error(`license embed failed: ${(err as Error).message}`);
        process.exit(1);
      }
    });
}
