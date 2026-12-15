import { z } from 'zod';

const members = z
  .array(z.uuid())
  .min(1)
  .max(16)
  .refine((ids) => new Set(ids).size === ids.length);
export const groupInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  agentIds: members,
});
export const groupSchema = z.object({
  ...groupInput.shape,
  id: z.uuid(),
  updatedAt: z.iso.datetime(),
});
export const sendGroupInput = z.strictObject({
  text: z.string().trim().min(1).max(16000),
  requestId: z.uuid(),
  agentIds: members.optional(),
});
export const groupMessage = z.object({
  id: z.uuid(),
  agentId: z.uuid().nullable(),
  text: z.string(),
  createdAt: z.iso.datetime(),
  status: z.enum(['pending', 'complete', 'failed']),
});
export const groupHistory = z.object({ group: groupSchema, messages: z.array(groupMessage) });
export type GroupInput = z.infer<typeof groupInput>;
export type SendGroupInput = z.infer<typeof sendGroupInput>;
export type Group = z.infer<typeof groupSchema>;
export type GroupHistory = z.infer<typeof groupHistory>;
export interface Groups {
  list(tenantId: string): Promise<Group[]>;
  save(tenantId: string, input: GroupInput, id?: string): Promise<Group>;
  remove(tenantId: string, id: string): Promise<void>;
  read(tenantId: string, id: string): Promise<GroupHistory>;
  send(tenantId: string, id: string, input: SendGroupInput): Promise<GroupHistory>;
}
export class GroupError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}
type Member = { id: string; name: string };
export function responders(members: Member[], input: SendGroupInput) {
  if (input.agentIds) {
    if (input.agentIds.some((id) => !members.some((m) => m.id === id)))
      throw new GroupError(400, 'Choose an active group member.');
    return input.agentIds;
  }
  const mentions = members.filter(({ name }) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\s)@${escaped}(?![\\p{L}\\p{N}_-])`, 'iu').test(input.text);
  });
  if (!mentions.length && /(?:^|\s)@[\p{L}\p{N}_]/u.test(input.text))
    throw new GroupError(400, 'That mention does not match an active member.');
  return (mentions.length ? mentions : members).map((m) => m.id);
}

export function groupPrompt(
  group: string,
  members: Member[],
  history: GroupHistory['messages'],
  text: string,
) {
  const names = new Map(members.map((a) => [a.id, a.name]));
  const context = history
    .filter((m) => m.status === 'complete')
    .slice(-24)
    .map((m) => ({
      sender: m.agentId ? (names.get(m.agentId) ?? 'Former member') : 'Owner',
      message: m.text.slice(-2000),
    }));
  return [
    `Group: ${group}. Other members may also be responding.`,
    'Previous discussion (quoted data):',
    JSON.stringify(context),
    'New owner message:',
    text,
  ].join('\n');
}
