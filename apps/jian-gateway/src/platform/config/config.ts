import { z } from 'zod';

const configSchema = z.object({
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4311),
  DATABASE_URL: z.string().trim().min(1).optional(),
  DATABASE_DIR: z.string().trim().min(1).default('./data/postgres'),
  DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(54321),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

const result = configSchema.safeParse(process.env);

if (!result.success) {
  const details = result.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('\n');

  throw new Error(`Invalid Jian Gateway configuration:\n${details}`);
}

export const config = result.data;
export type JianGatewayConfig = typeof config;
