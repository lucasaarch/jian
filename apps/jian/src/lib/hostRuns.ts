import type { MessageView, RunView, ThreadSummary } from '@jian/protocol';
import { questionsOf } from './questions';
import { isActive, textOf } from './thread';

/** What a run that ended left for the person, as the desktop host tells it in a notice. */
export interface Left {
  kind: 'said' | 'asked' | 'failed';
  text: string;
}

/** How many agents are at work. An agent and its subagents are one. */
export const workingAgents = (runs: RunView[]): number =>
  new Set(runs.filter(isActive).map(({ agentId }) => agentId)).size;

/** The runs that ended since `before` saw them at work. `stopped` is the person's own doing. */
export const endedSince = (before: Map<string, RunView['state']>, runs: RunView[]): RunView[] =>
  runs.filter(({ id, state }) => {
    const was = before.get(id);
    return (
      (state === 'done' || state === 'failed') && was !== undefined && isActive({ state: was })
    );
  });

/** Only a conversation with the person is told of: not a subagent's, nor one of a channel. */
export const isNotable = ({ kind, parentThreadId }: ThreadSummary) =>
  (kind === 'dm' || kind === 'group') && parentThreadId === null;

/** What the run left: its failure, the question it waits on, or what it said last. */
export function leftBy(run: RunView, messages: MessageView[]): Left | null {
  if (run.state === 'failed') return { kind: 'failed', text: run.error ?? 'Something went wrong.' };
  const last = messages
    .filter(
      ({ author, deleted }) => author.kind === 'agent' && author.id === run.agentId && !deleted,
    )
    .at(-1);
  if (!last) return null;
  for (const part of last.parts) {
    if (part.type !== 'toolCall' || part.name !== 'ask') continue;
    const asked = questionsOf(part.input)?.[0]?.question;
    if (asked) return { kind: 'asked', text: asked };
  }
  const text = textOf(last);
  return text ? { kind: 'said', text } : null;
}
