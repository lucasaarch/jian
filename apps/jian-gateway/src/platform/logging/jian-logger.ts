import pino, { type DestinationStream, type Logger as Pino } from 'pino';
import type { LogContext, Logger } from '../../core/ports/index.js';
import type { JianGatewayConfig } from '../config/config.js';

interface LoggerDependencies {
  config: JianGatewayConfig;
  destination?: string | DestinationStream;
}

function topLevelProperties(json: string): { key: string; value: string }[] | null {
  const contentEnd = json.endsWith('\n') ? json.length - 1 : json.length;
  if (json[0] !== '{' || json[contentEnd - 1] !== '}') return null;

  const properties: { key: string; value: string }[] = [];
  let position = 1;

  while (position < contentEnd - 1) {
    const propertyStart = position;
    if (json[position] !== '"') return null;

    position++;
    let escaped = false;
    while (position < contentEnd && (escaped || json[position] !== '"')) {
      if (escaped) escaped = false;
      else if (json[position] === '\\') escaped = true;
      position++;
    }
    if (position >= contentEnd) return null;
    const key = json.slice(propertyStart, position + 1);

    position++;
    while (json[position] === ' ') position++;
    if (json[position] !== ':') return null;
    position++;

    let depth = 0;
    let inString = false;
    escaped = false;
    while (position < contentEnd - 1) {
      const character = json[position];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
      } else if (character === '"') inString = true;
      else if (character === '{' || character === '[') depth++;
      else if ((character === '}' || character === ']') && depth > 0) depth--;
      else if (character === ',' && depth === 0) break;
      position++;
    }

    properties.push({ key, value: json.slice(propertyStart, position) });
    if (json[position] !== ',') break;
    position++;
  }

  return properties;
}

function orderLogFields(json: string): string {
  const properties = topLevelProperties(json);
  if (!properties) return json;

  const leadingKeys = ['"level"', '"time"', '"msg"'];
  const ordered = leadingKeys.flatMap((key) => {
    const index = properties.findIndex((property) => property.key === key);
    return index === -1 ? [] : [properties.splice(index, 1)[0]?.value ?? ''];
  });
  const fields = [...ordered, ...properties.map((property) => property.value)].filter(Boolean);
  const contentEnd = json.endsWith('\n') ? json.length - 1 : json.length;

  return `{${fields.join(',')}}${json.slice(contentEnd)}`;
}

export function pinoOptions(config: JianGatewayConfig): pino.LoggerOptions {
  return {
    level: config.LOG_LEVEL,
    messageKey: 'msg',
    timestamp: pino.stdTimeFunctions.isoTime,
    base: {},
    formatters: { level: (label) => ({ level: label }) },
    redact: {
      paths: [
        'password',
        '*.password',
        'databaseUrl',
        'DATABASE_URL',
        'JIAN_REDIS_URL',
        'JIAN_REPLICA_URL',
        'CLOUD_PROVISIONING_TOKEN',
        'connectionString',
        '*.connectionString',
        'authorization',
        'headers.authorization',
        '*.authorization',
      ],
      censor: '[Redacted]',
    },
    // Pino uses its own field order; keep operational timestamps and messages visible first.
    hooks: { streamWrite: orderLogFields },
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
