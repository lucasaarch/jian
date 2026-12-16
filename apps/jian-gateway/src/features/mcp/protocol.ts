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

export const mcpServerSpec = mcpOptions
  .extend({
    url: httpUrl,
    bearerToken: z
      .string()
      .regex(/^[A-Za-z0-9._~+/-]+=*$/)
      .min(8)
      .max(4_096)
      .optional(),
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
