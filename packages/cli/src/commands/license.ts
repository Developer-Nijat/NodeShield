import { Command } from 'commander';
import { logger } from '../utils/logger';

export function registerLicenseCommand(program: Command): void {
  const license = program
    .command('license')
    .description('License management (Phase 4+)');

  license
    .command('init')
    .description('Generate an Ed25519 keypair under ./keys/')
    .action(() => {
      logger.error('nodeshield license init: not implemented yet (Phase 4).');
      process.exit(2);
    });

  license
    .command('generate')
    .description('Issue a signed license file')
    .requiredOption('--customer <name>', 'Customer name')
    .requiredOption('--expires <YYYY-MM-DD>', 'Expiry date')
    .option('--features <list>', 'Comma-separated feature flags', '')
    .requiredOption('--out <file>', 'Output license file path')
    .action(() => {
      logger.error('nodeshield license generate: not implemented yet (Phase 4).');
      process.exit(2);
    });

  license
    .command('verify')
    .description('Verify a license file (JS-side, for testing)')
    .requiredOption('--license <file>', 'License file path')
    .action(() => {
      logger.error('nodeshield license verify: not implemented yet (Phase 4).');
      process.exit(2);
    });
}
