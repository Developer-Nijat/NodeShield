import { Command } from 'commander';
import { logger } from '../utils/logger';

export function registerPackageCommand(program: Command): void {
  program
    .command('package')
    .description('Wrap a built project into a single native executable (Phase 3+)')
    .argument('<project-dir>', 'Path to the project to protect')
    .option('-o, --out <dir>', 'Output directory', 'dist')
    .option('-n, --name <appname>', 'Executable name')
    .option('-t, --target <platform-arch>', 'Target platform (e.g., linux-x64)')
    .option('--sign', 'Run code signing hook after building')
    .action(() => {
      logger.error('nodeshield package: not implemented yet (Phase 3+).');
      process.exit(2);
    });
}
