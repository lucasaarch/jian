/** Saved conversation source selections shared by history and turn requests. */
import { z } from 'zod';

const folderSource = z
  .string()
  .max(4096)
  .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\).+$/)
  .refine((path) => !path.includes('\0'));
export const conversationSources = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('folders'),
    folders: z.array(folderSource).min(1).max(8),
  }),
  z.strictObject({
    kind: z.literal('repositories'),
    repositories: z
      .array(
        z
          .string()
          .max(140)
          .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/),
      )
      .min(1)
      .max(8),
  }),
]);
export type ConversationSource = z.infer<typeof conversationSources>;
