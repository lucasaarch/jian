/** Supported MCP transports and limits shared by configuration and execution. */
import { z } from 'zod';

const httpUrl = z
  .url()
  .max(2_048)
  .refine((value) => {
    const url = URL.parse(value);
    if (!url) return false;
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    );
  }, 'Use HTTPS or a loopback HTTP endpoint, without credentials, a query string or a fragment.');

const mcpOptions = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  tools: z.array(z.string().min(1).max(120)).max(512).optional(),
});

const reservedHeaders = new Set([
  'accept',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'forwarded',
  'host',
  'mcp-protocol-version',
  'mcp-session-id',
  'proxy-authorization',
  'transfer-encoding',
]);
const header = z
  .string()
  .max(128)
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)
  .refine(
    (value) =>
      !reservedHeaders.has(value.toLowerCase()) && !value.toLowerCase().startsWith('x-forwarded-'),
  );
const headers = z
  .record(
    header,
    z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[\t\x20-\x7e]+$/),
  )
  .refine((value) => {
    const keys = Object.keys(value).map((name) => name.toLowerCase());
    return keys.length > 0 && keys.length <= 16 && keys.length === new Set(keys).size;
  }, 'Provide up to 16 distinct credential headers.');

export const mcpServerSpec = mcpOptions
  .extend({
    url: httpUrl,
    bearerToken: z
      .string()
      .regex(/^[A-Za-z0-9._~+/-]+=*$/)
      .min(8)
      .max(4_096)
      .optional(),
    headers: headers.optional(),
  })
  .strict();

const processString = z
  .string()
  .max(8_192)
  .refine((value) => !value.includes('\0'));
const envName = z
  .string()
  .max(256)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

export const stdioMcpServerSpec = mcpOptions
  .extend({
    command: processString.refine((value) => value.trim().length > 0),
    args: z.array(processString).max(128).optional(),
    cwd: processString.refine((value) => value.length > 0).optional(),
    env: z.record(envName, processString).optional(),
    envVars: z.array(envName).max(128).optional(),
  })
  .strict();

export const mcpConnectionSchema = z.union([mcpServerSpec, stdioMcpServerSpec]);
export type McpConnection = z.infer<typeof mcpConnectionSchema>;

export const storedMcpConnection = z.union([
  mcpServerSpec.extend({ oauthId: z.uuid() }),
  stdioMcpServerSpec,
  mcpServerSpec,
]);
export type StoredMcpConnection = z.infer<typeof storedMcpConnection>;
export const startMcpOAuthSchema = mcpServerSpec.pick({ name: true, url: true }).extend({
  redirectUri: z
    .string()
    .max(256)
    .regex(/^http:\/\/127\.0\.0\.1:\d{1,5}\/oauth\/[a-f0-9]{32}$/),
});
export const completeMcpOAuthSchema = z.strictObject({
  code: z.string().min(1).max(8192),
  state: z.string().regex(/^[a-f0-9]{64}$/),
  issuer: z.url().max(2048).optional(),
});
