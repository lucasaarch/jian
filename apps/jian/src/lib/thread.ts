import type { MessageView, RunView } from '@jian/protocol';

/** What the panel holds of a thread: its newest messages, oldest first, and its runs, newest first. */
export interface ThreadData {
  messages: MessageView[];
  /** Where the messages before these begin; null when there are none. */
  older: string | null;
  runs: RunView[];
}

/** Puts messages in, in their places. One that is already there is replaced. */
export function withMessages(current: MessageView[], added: MessageView[]): MessageView[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of added) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** Puts a run in. An older account of it, come late, does not undo a newer one. */
export function withRun(runs: RunView[], run: RunView): RunView[] {
  const known = runs.find(({ id }) => id === run.id);
  if (!known) return [run, ...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (known.updatedAt > run.updatedAt) return runs;
  return runs.map((item) => (item.id === run.id ? run : item));
}

/** A fresh reading over what was held: what was heard meanwhile stays, what is older is dropped. */
export function refreshed(held: ThreadData | undefined, read: ThreadData): ThreadData {
  if (!held) return read;
  const last = read.messages.at(-1)?.seq ?? 0;
  return {
    messages: withMessages(
      read.messages,
      held.messages.filter(({ seq }) => seq > last),
    ),
    older: read.older,
    runs: held.runs.reduce(withRun, read.runs),
  };
}

export const isActive = ({ state }: Pick<RunView, 'state'>) =>
  state === 'queued' || state === 'running' || state === 'waiting';

export const activeRun = ({ runs }: ThreadData) => runs.find(isActive);

/** What a person wrote that came too late for the run that just ended, and has had no answer. */
export function unanswered({ messages, runs }: ThreadData): MessageView | undefined {
  const [latest] = runs;
  const last = messages
    .filter(({ author, deleted }) => author.kind !== 'system' && !deleted)
    .at(-1);
  if (latest?.state !== 'done' || last?.author.kind !== 'member') return undefined;
  // One from before the run began is one it read, and chose not to answer.
  return last.createdAt >= latest.createdAt ? last : undefined;
}

/** Whether it is the last thing said, so that nothing answers it. */
export const isLastSaid = ({ messages }: ThreadData, id: string) =>
  messages.filter(({ author, deleted }) => author.kind !== 'system' && !deleted).at(-1)?.id === id;

export interface ToolUse {
  id: string;
  name: string;
  outcome: 'working' | 'done' | 'failed' | 'dropped';
  /** What it was given, as JSON text. */
  input: string;
  /** What came back, once it has. */
  result: string | null;
  /** How long it took, where that was counted. */
  ms: number | null;
}

/** How each tool call of these messages ended. One with no result only works while a run does. */
export function toolUses(messages: MessageView[], working: boolean): Map<string, ToolUse> {
  const uses = new Map<string, ToolUse>();
  for (const { parts } of messages) {
    for (const part of parts) {
      if (part.type === 'toolCall') {
        uses.set(part.id, {
          id: part.id,
          name: part.name,
          outcome: working ? 'working' : 'dropped',
          input: part.input,
          result: null,
          ms: null,
        });
      } else if (part.type === 'toolResult') {
        const use = uses.get(part.id);
        if (!use) continue;
        use.outcome = part.isError ? 'failed' : 'done';
        use.result = part.text;
        use.ms = part.ms;
      }
    }
  }
  return uses;
}

export const textOf = ({ parts }: MessageView) =>
  parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n\n')
    .trim();

/** `read_file` as a person says it: "read file". */
export const toolLabel = (name: string) =>
  name.replace(/^.*__/, '').replace(/[_-]+/g, ' ').trim() || name;
