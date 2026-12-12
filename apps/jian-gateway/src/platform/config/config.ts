import { z } from 'zod';
import { getDefaultDatabaseDirectory } from './database-directory.js';

const configSchema = z
  .object({
    HOST: z.string().trim().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(0).max(65535).default(4311),
    TENANCY_MODE: z.enum(['local', 'cloud']).default('local'),
    CLOUD_PROVISIONING_TOKEN: z.string().trim().min(32).optional(),
    JIAN_LOCAL_ACCESS_TOKEN: z.string().min(32).optional(),
    JIAN_MASTER_KEY: z.string().trim().min(1).optional(),
    DATABASE_URL: z.string().trim().min(1).optional(),
    DATABASE_DIR: z.string().trim().min(1).default(getDefaultDatabaseDirectory()),
    DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(54321),
    JIAN_CODING_SHELL: z.stringbool().optional(),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .superRefine((config, ctx) => {
    if (config.TENANCY_MODE === 'cloud' && !config.CLOUD_PROVISIONING_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLOUD_PROVISIONING_TOKEN'],
        message: 'is required when TENANCY_MODE is cloud',
      });
    }
    if ((config.TENANCY_MODE === 'cloud' || config.DATABASE_URL) && !config.JIAN_MASTER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['JIAN_MASTER_KEY'],
        message: 'is required for cloud tenancy or an external database',
      });
    }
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
