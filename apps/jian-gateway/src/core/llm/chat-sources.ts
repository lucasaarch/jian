import { z } from 'zod';

export const maxChatSources = 8;
export const repositoryName = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/);
const folderPath = z
  .string()
  .max(4096)
  .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\).+$/)
  .refine((path) => !path.includes(String.fromCharCode(0)));

export const chatSources = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('folders'),
    folders: z.array(folderPath).min(1).max(maxChatSources),
  }),
  z.strictObject({
    kind: z.literal('repositories'),
    repositories: z.array(repositoryName).min(1).max(maxChatSources),
  }),
]);

export type ChatSources = z.infer<typeof chatSources>;

type PreviewSource = { kind: 'folder'; path: string } | { kind: 'github'; repository: string };

export function savedChatSources(
  workspace?: { chatSources?: ChatSources; chatProject?: PreviewSource } | null,
): ChatSources | undefined {
  if (workspace?.chatSources) return workspace.chatSources;
  const preview = workspace?.chatProject;
  if (!preview) return undefined;
  // Existing conversations created while trying the single-source preview keep their selection.
  return preview.kind === 'folder'
    ? { kind: 'folders', folders: [preview.path] }
    : { kind: 'repositories', repositories: [preview.repository] };
}
