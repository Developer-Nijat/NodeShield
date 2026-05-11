#!/usr/bin/env node
import { Command } from 'commander';
import { registerBuildCommand } from './commands/build';
import { registerPackageCommand } from './commands/package';
import { registerLicenseCommand } from './commands/license';

const program = new Command();

program
  .name('nodeshield')
  .description('Code-protection pipeline for Node.js applications')
  .version('0.1.0');

registerBuildCommand(program);
registerPackageCommand(program);
registerLicenseCommand(program);

program.parseAsync(process.argv).catch((err: Error) => {
  console.error(`[nodeshield] fatal: ${err.message}`);
  process.exit(1);
});
