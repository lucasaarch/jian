/**
 * The Gateway shares one Pino instance per process. Modules import the functions below for
 * operational events. Fastify uses the same instance and adds request IDs through its child
 * loggers. Both paths share the same default level, timestamp format, and redaction rules.
 *
 * Logs go to stderr so commands such as the OpenAPI exporter can write JSON to stdout. Writes
 * are synchronous so startup and shutdown messages reach the stream before Electron exits.
 * Pass identifiers and operational metadata as structured fields. Redaction covers known
 * field names and cannot scrub credentials embedded in arbitrary messages or payloads.
 */
import pino from 'pino';

type LogContext = Record<string, unknown>;

const logger = pino(
  {
    timestamp: pino.stdTimeFunctions.isoTime,
    base: null,
    formatters: { level: (label) => ({ level: label }) },
    redact: [
      'password',
      '*.password',
      'databaseUrl',
      'DATABASE_URL',
      'JIAN_LOCAL_ACCESS_TOKEN',
      'JIAN_MASTER_KEY',
      'JIAN_REDIS_URL',
      'JIAN_REPLICA_URL',
      'CLOUD_PROVISIONING_TOKEN',
      'connectionString',
      '*.connectionString',
      'authorization',
      'headers.authorization',
      'headers["x-jian-cloud-access"]',
      '*.authorization',
    ],
  },
  pino.destination({ dest: process.stderr.fd, sync: true }),
);

/** Fastify uses the shared instance to attach context to request logs. */
export const httpLogger = logger;

export function debug(message: string, context?: LogContext): void {
  logger.debug(context ?? {}, message);
}

export function info(message: string, context?: LogContext): void {
  logger.info(context ?? {}, message);
}

export function warn(message: string, context?: LogContext): void {
  logger.warn(context ?? {}, message);
}

export function error(message: string, context?: LogContext): void {
  logger.error(context ?? {}, message);
}
