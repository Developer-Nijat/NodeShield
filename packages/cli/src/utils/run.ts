import { spawnSync, SpawnSyncOptions } from 'child_process';

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

// Wrapper around spawnSync. Always shell: false to prevent shell injection.
export function run(
  command: string,
  args: string[],
  options: SpawnSyncOptions = {},
): RunResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    shell: false,
    ...options,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
  };
}
