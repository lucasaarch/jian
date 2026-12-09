import pino, { type DestinationStream, type Logger as Pino } from 'pino';
import type { LogContext, Logger } from '../../core/ports/index.js';
import type { JianGatewayConfig } from '../config/config.js';

interface LoggerDependencies {
  config: JianGatewayConfig;
  destination?: string | DestinationStream;
}

export function pinoOptions(config: JianGatewayConfig): pino.LoggerOptions {
  return {
    level: config.LOG_LEVEL,
    base: { service: 'jian-gateway' },
    redact: {
      paths: [
        'password',
        '*.password',
        'databaseUrl',
        'DATABASE_URL',
        'CLOUD_PROVISIONING_TOKEN',
        'connectionString',
        '*.connectionString',
        'authorization',
        'headers.authorization',
        '*.authorization',
      ],
      censor: '[Redacted]',
    },
  };
}

export class JianLogger implements Logger {
  readonly instance: Pino;

  constructor({ config, destination }: LoggerDependencies) {
    const output = typeof destination === 'string' ? pino.destination(destination) : destination;
    this.instance = pino(pinoOptions(config), output);
  }

  debug(message: string, context?: LogContext): void {
    this.instance.debug(context ?? {}, message);
  }

  info(message: string, context?: LogContext): void {
    this.instance.info(context ?? {}, message);
  }

  warn(message: string, context?: LogContext): void {
    this.instance.warn(context ?? {}, message);
  }

  error(message: string, context?: LogContext): void {
    this.instance.error(context ?? {}, message);
  }

  flush(): void {
    this.instance.flush();
  }
}
