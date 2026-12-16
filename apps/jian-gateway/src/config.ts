/**
 * Parses environment settings for Electron, standalone Gateway services, and CLI
 * entry points. Each field documents its consumer and default. The checks below the
 * schema validate combinations that must be configured together before startup.
 *
 * Desktop supplies its own ports, local token, and data directory. A standalone
 * Gateway can use embedded PostgreSQL or connect to a shared external database.
 */
import { homedir } from 'node:os';
import { isAbsolute, posix, win32 } from 'node:path';
import { z } from 'zod';

const configSchema = z
  .object({
    // HTTP bind address. The default listener is reachable only over IPv4 loopback.
    HOST: z.string().trim().min(1).default('127.0.0.1'),

    // HTTP port, defaulting to 4311. Set 0 to let the OS choose a free port at startup.
    PORT: z.coerce.number().int().min(0).max(65535).default(4311),

    // Local uses one tenant for Desktop or self-hosting. Cloud uses the tenant in the
    // Jian Cloud access token. Replicas of an installation must share the same mode.
    TENANCY_MODE: z.enum(['local', 'cloud']).default('local'),

    // Trusted Jian Cloud origin. Defaults to https://cloud.usejian.app. The active
    // Gateway uses this origin to validate the issuer and fetch public signing keys.
    JIAN_CLOUD_URL: z
      .url({ protocol: /^https?$/ })
      .refine((value) => {
        const url = new URL(value);
        return (
          (url.protocol === 'https:' ||
            url.hostname === '127.0.0.1' ||
            url.hostname === 'localhost') &&
          url.href === `${url.origin}/`
        );
      }, 'must be an HTTPS origin without credentials, or HTTP on loopback')
      .optional(),

    // Bearer token for local tenancy, supplied by Desktop or set by the VPS operator.
    // Required for replicas and non-loopback listeners in local mode.
    JIAN_LOCAL_ACCESS_TOKEN: z.string().min(32).optional(),

    // Base64-encoded 32-byte secret, required with external PostgreSQL or cloud tenancy.
    // Seals provider credentials and signs replica addresses. Replicas share an
    // installation key. Embedded installs can use a generated key beside their data.
    JIAN_MASTER_KEY: z
      .string()
      .trim()
      .refine((value) => {
        const key = Buffer.from(value, 'base64');
        return key.length === 32 && key.toString('base64') === value;
      }, 'must encode 32 bytes in base64')
      .optional(),

    // Shared Redis endpoint for shard leases and replica departure notifications.
    // Enable sharding by configuring this endpoint, DATABASE_URL and JIAN_MASTER_KEY.
    // Replicas discover their own addresses after binding the HTTP listener.
    JIAN_REDIS_URL: z.url({ protocol: /^rediss?$/, hostname: /.+/ }).optional(),

    // PostgreSQL connection string. Omit it to run embedded PostgreSQL.
    // All replicas of one installation must use the same external database.
    DATABASE_URL: z.string().trim().min(1).optional(),

    // Data directory for embedded PostgreSQL. Defaults to the OS-specific Jian directory
    // returned by getDefaultDatabaseDirectory. Desktop supplies a profile-specific path.
    DATABASE_DIR: z.string().trim().min(1).optional(),

    // Loopback port for embedded PostgreSQL, defaulting to 54321.
    DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(54321),
  })
  .superRefine((config, ctx) => {
    if (config.JIAN_REDIS_URL && !config.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'is required for gateway replicas',
      });
    }
    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(config.HOST.toLowerCase());
    if (
      config.TENANCY_MODE === 'local' &&
      !config.JIAN_LOCAL_ACCESS_TOKEN &&
      (!loopback || config.JIAN_REDIS_URL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['JIAN_LOCAL_ACCESS_TOKEN'],
        message: 'is required for local tenancy on a non-loopback address or with replicas',
      });
    }
    if (
      (config.TENANCY_MODE === 'cloud' || config.DATABASE_URL || config.JIAN_REDIS_URL) &&
      !config.JIAN_MASTER_KEY
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['JIAN_MASTER_KEY'],
        message: 'is required for cloud tenancy or an external database',
      });
    }
  });

/**
 * Resolve configuration from an explicit environment or from the current process. Errors expose variable names and
 * validation messages so startup can report a bad configuration without printing secrets.
 */
export function readConfig(environment: NodeJS.ProcessEnv = process.env) {
  const result = configSchema.safeParse(environment);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid Jian Gateway configuration:\n${details}`);
  }

  return {
    ...result.data,
    DATABASE_DIR: result.data.DATABASE_DIR ?? getDefaultDatabaseDirectory({ environment }),
  };
}

/** The process environment is loaded before the Gateway imports this module. */
export const config = readConfig();

// Archived callers can still supply their old fixture inputs directly. Environment
// parsing only returns the fields declared in configSchema.
export type JianGatewayConfig = ReturnType<typeof readConfig> & {
  CLOUD_PROVISIONING_TOKEN?: string;
  JIAN_REPLICA_URL?: string;
  JIAN_CODING_SHELL?: boolean;
};

interface DatabaseDirectoryOptions {
  platform?: NodeJS.Platform;
  homeDirectory?: string;
  environment?: Partial<Pick<NodeJS.ProcessEnv, 'LOCALAPPDATA' | 'XDG_DATA_HOME'>>;
}

/** Use the platform data directory so a different working directory still opens the same cluster. */
export function getDefaultDatabaseDirectory({
  platform = process.platform,
  homeDirectory = homedir(),
  environment = process.env,
}: DatabaseDirectoryOptions = {}): string {
  if (platform === 'win32') {
    const baseDirectory = environment.LOCALAPPDATA;
    const localDataDirectory =
      baseDirectory && win32.isAbsolute(baseDirectory)
        ? baseDirectory
        : win32.join(homeDirectory, 'AppData', 'Local');
    return win32.join(localDataDirectory, 'Jian', 'Gateway', 'postgres');
  }

  if (platform === 'darwin') {
    return posix.join(
      homeDirectory,
      'Library',
      'Application Support',
      'Jian',
      'Gateway',
      'postgres',
    );
  }

  const xdgDataHome = environment.XDG_DATA_HOME;
  const baseDirectory =
    xdgDataHome && isAbsolute(xdgDataHome)
      ? xdgDataHome
      : posix.join(homeDirectory, '.local', 'share');
  return posix.join(baseDirectory, 'jian', 'gateway', 'postgres');
}
