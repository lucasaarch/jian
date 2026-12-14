import { z } from 'zod';

export const repositoryName = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/);

export const chatProject = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('folder'),
      path: z
        .string()
        .max(4096)
        .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\).+$/)
        .refine((path) => !path.includes(String.fromCharCode(0))),
    })
    .strict(),
  z.object({ kind: z.literal('github'), repository: repositoryName }).strict(),
]);

export type ChatProject = z.infer<typeof chatProject>;
