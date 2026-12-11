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

export const mcpServerSpec = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    url: httpUrl,
    bearerToken: z
      .string()
      .regex(/^[A-Za-z0-9._~+/-]+=*$/)
      .min(8)
      .max(4_096)
      .optional(),
    tools: z.array(z.string().min(1).max(120)).max(512).optional(),
  })
  .strict();
