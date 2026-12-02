import type { AgentSummary, MessageView, ThreadSummary } from '@jian/protocol';

/** The groups, the one written in last first. */
export const groupsOf = (threads: ThreadSummary[]) =>
  threads
    .filter(({ kind, archived }) => kind === 'group' && !archived)
    .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '') || b.seq - a.seq);

/** The agents of a group, as the owner knows them. One archived or hidden is not listed. */
export const membersOf = (group: ThreadSummary, agents: AgentSummary[]) =>
  group.participants.flatMap((who) => {
    const agent = who.kind === 'agent' ? agents.find(({ id }) => id === who.id) : undefined;
    return agent ? [agent] : [];
  });

/** `@name` not glued to a word before it (an address) and not followed by a word character or a hyphen. */
const mentions = (text: string, name: string) =>
  new RegExp(`(?<!\\w)@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(text);

/**
 * Whom a message to a group is for. The agents it names with `@` and their name, in any case:
 * the panel alone reads mentions, and the gateway answers the agents it is asked for. The others
 * only see the message.
 * With no name in it, the agent that spoke last answers, so a conversation with one of them goes
 * on without writing its name each time; before anyone spoke, the first of the group does.
 * `text` is what to send: with nobody named, the name is put in front, so the others read
 * who it was for.
 */
export function addressed(
  text: string,
  members: AgentSummary[],
  messages: MessageView[],
): { to: AgentSummary[]; text: string } {
  const named = members.filter(({ name }) => mentions(text, name));
  if (named.length > 0) return { to: named, text };
  const last = [...messages].reverse().find(({ author }) => author.kind === 'agent')?.author.id;
  const to = members.find(({ id }) => id === last) ?? members[0];
  return to ? { to: [to], text: `@${to.name} ${text}` } : { to: [], text };
}
