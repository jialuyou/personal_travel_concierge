import { pino } from 'pino';

/**
 * Pretty output in development, structured JSON in production so container
 * logs stay machine-readable.
 */
export function createLogger(level: string, pretty: boolean): Logger {
  return pino(
    pretty
      ? { level, transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } } }
      : { level },
  );
}

export type Logger = ReturnType<typeof pino>;
