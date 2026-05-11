type Level = 'info' | 'warn' | 'error' | 'debug';

const PREFIX = '[nodeshield]';

function emit(level: Level, message: string, extra?: unknown): void {
  const line = `${PREFIX} ${level.toUpperCase()} ${message}`;
  if (level === 'error' || level === 'warn') {
    if (extra !== undefined) console.error(line, extra);
    else console.error(line);
  } else {
    if (extra !== undefined) console.log(line, extra);
    else console.log(line);
  }
}

export const logger = {
  info: (msg: string, extra?: unknown): void => emit('info', msg, extra),
  warn: (msg: string, extra?: unknown): void => emit('warn', msg, extra),
  error: (msg: string, extra?: unknown): void => emit('error', msg, extra),
  debug: (msg: string, extra?: unknown): void => {
    if (process.env.NODESHIELD_DEBUG) emit('debug', msg, extra);
  },
};
