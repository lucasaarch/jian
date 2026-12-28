import type { Message, Run, RunApproval, RunQuestion, Subagent, ToolStep } from '../../../lib/api';
import type { Outgoing } from '../../../lib/stores/outbox';
import { placeCrew, reportOf } from '../crew';
import { type DisplayMessage, groupMessages } from '../group-messages';
import { placeSteps } from '../progress';
import { running } from '../status';
import { liveRows } from './rows-live';
import type { ConversationState } from './store';
import { answers, toldTurn, turnOf } from './turns';

/**
 * One thing drawn in the conversation, keyed so the element that drew it stays while it does.
 * A row rebuilt from a turn nothing touched holds the same values, so `sameRow` lets it be.
 */
export type Row =
  | {
      kind: 'message';
      key: string;
      /** The message, or the agent's consecutive lines joined into one answer. */
      message: Message;
      /** The last line joined into `message`, which the work after it follows. */
      lastMessage: Message;
      previous?: Message;
      /** Agents spawned before this line was written, drawn above it. */
      crewBefore: Subagent[];
      /** Never drawn before: the only rows that animate in. */
      fresh: boolean;
      /** The aspect ratio of an image the turn drew, so its frame holds before it loads. */
      drawn?: string;
      /** Original messages behind joined Markdown, for replies to individual bubbles. */
      sources?: Message[];
    }
  | {
      kind: 'approval';
      key: string;
      runId: string;
      approval: RunApproval;
      crewBefore: Subagent[];
      fresh: boolean;
    }
  | {
      kind: 'question';
      key: string;
      runId: string;
      question: RunQuestion;
      crewBefore: Subagent[];
      fresh: boolean;
    }
  | { kind: 'crew'; key: string; agents: Subagent[] }
  | { kind: 'outgoing'; key: string; item: Outgoing }
  | {
      kind: 'live';
      key: string;
      /** None while a sent message is not a turn yet: the agent is drawn starting. */
      runId?: string;
      /** This conversation's own turn, or the other agent's while it answers a question. */
      side: 'self' | 'call';
      status: Run['status'];
      createdAt: string;
      /** Only the tools since the turn last said something. */
      steps: ToolStep[];
      crew: Subagent[];
    };

export type RowsInput = Pick<
  ConversationState,
  'messages' | 'tools' | 'asks' | 'callTools' | 'run' | 'callRun' | 'subagents' | 'keys' | 'awaited'
> & {
  outgoing: Outgoing[];
  sessionId: string;
  /** The row keys already drawn: the first build of a page and an earlier page count as seen. */
  seen: ReadonlySet<string>;
};

export type Placed = ReturnType<typeof placeSteps>;

const sameItems = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((item, at) => item === b[at]);

/**
 * Whether a row rebuilt says what the one drawn said. Values compare by identity, as the store
 * keeps what a read did not change; arrays compare item by item.
 */
export function sameRow(a: Row, b: Row): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;

  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((field) => {
    const one = left[field];
    const other = right[field];
    if (one === other) return true;
    if (Array.isArray(one) && Array.isArray(other)) return sameItems(one, other);
    return false;
  });
}

/**
 * The answer joined from several lines, by its first line: the same object while the lines are,
 * so the row of a turn nothing touched is not drawn again for a join made anew.
 */
const joins = new WeakMap<Message, { sources: Message[]; message: Message }>();

function steady({ message, index, lastIndex }: DisplayMessage, messages: Message[]) {
  const first = messages[index];
  if (!first || message === first) return message;
  const sources = messages.slice(index, lastIndex + 1);
  const known = joins.get(first);
  if (known && sameItems(known.sources, sources)) return known.message;
  joins.set(first, { sources, message });

  return message;
}

/**
 * A line the owner sent while a turn was already at work joins that turn, and divides its work
 * as the agent's own lines do: what was done before it stays above it, what came after below.
 */
function steersOf(messages: Message[]) {
  const opened = new Set<string>();
  const sent = new Set<string>();
  for (const message of messages) {
    if (!toldTurn(message) || !message.runId) continue;
    if (opened.has(message.runId)) sent.add(message.id);
    else opened.add(message.runId);
  }

  return sent;
}

/** A tool between two messages keeps their Markdown and live previews separate. */
function placeTurns(input: RowsInput, steers: Set<string>) {
  const said = new Map<string, { lines: Message[]; call: boolean }>();
  for (const message of input.messages) {
    const turn = turnOf(message);
    if (!turn || !(answers(message) || steers.has(message.id))) continue;
    const known = said.get(turn) ?? { lines: [], call: Boolean(message.call) };
    known.lines.push(message);
    said.set(turn, known);
  }

  return new Map(
    [...said].map(([turn, { lines, call }]): [string, Placed] => [
      turn,
      placeSteps((call ? input.callTools : input.tools).get(turn) ?? [], lines),
    ]),
  );
}

/** The last question this profile carried to another agent, while its answer has not come. */
function pendingCall(messages: Message[]) {
  const last = messages.filter((message) => message.call && message.role === 'assistant').at(-1);
  const call = last?.call;
  if (!call) return undefined;

  return messages.some((message) => message.role === 'user' && message.call?.runId === call.runId)
    ? undefined
    : call;
}

/**
 * The conversation as rows to draw, in order: each line or joined answer with the work around
 * it, then what was sent and has not come back, then the turns at work. Never reads the text a
 * turn is writing, so a text update builds nothing.
 */
export function buildRows(input: RowsInput): Row[] {
  const { messages, tools, asks, run, keys, seen } = input;
  const isRunning = running(run);
  const steers = steersOf(messages);
  const placed = placeTurns(input, steers);
  const crew = placeCrew(input.subagents, messages.filter(answers));
  const call = pendingCall(messages);
  const lastAssistant = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.runId) lastAssistant.set(message.runId, index);
  });
  const rows: Row[] = [];

  const groups = groupMessages(messages, placed, crew.before, asks);

  for (const group of groups) {
    const { lastMessage, index, lastIndex } = group;
    const message = steady(group, messages);
    const crewBefore = crew.before.get(message.id) ?? [];
    const asked = message.runId ? asks.get(message.runId) : undefined;
    // A run that stops to ask ends on the line it asked with: its last word is the card,
    // whatever the gateway wrote in it.
    const asking =
      message.role === 'assistant' && (lastAssistant.get(message.runId ?? '') ?? -1) <= lastIndex;
    // What the gateway wrote around a pause stays out: the note that tells the agent to carry
    // on, Compact now, and the reply that answered or decided, which its card already shows.
    const pause =
      message.purpose === 'resume' ||
      message.purpose === 'compact' ||
      (message.purpose === 'answer' &&
        (Boolean(asked?.approval) || Boolean(asked?.question?.choices?.includes(message.content))));
    // A finished agent's report is the agent's mail; its card already says it ended.
    const hidden = pause || Boolean(reportOf(message, input.subagents));

    if (!hidden && asking && asked?.approval && message.runId) {
      const key = `approval:${message.id}`;
      rows.push({
        kind: 'approval',
        key,
        runId: message.runId,
        approval: asked.approval,
        crewBefore,
        fresh: !seen.has(key),
      });
    } else if (!hidden && asking && asked?.question && message.runId) {
      const key = `question:${message.id}`;
      rows.push({
        kind: 'question',
        key,
        runId: message.runId,
        question: asked.question,
        crewBefore,
        fresh: !seen.has(key),
      });
    } else if (!hidden) {
      const key = keys.get(message.id) ?? message.id;
      rows.push({
        kind: 'message',
        key,
        message,
        lastMessage,
        sources: index === lastIndex ? undefined : messages.slice(index, lastIndex + 1),
        previous: messages[index - 1],
        crewBefore,
        fresh: !seen.has(key),
        drawn: (message.runId ? tools.get(message.runId) : undefined)?.find(
          (step) => step.toolName === 'generate_image' && step.aspectRatio,
        )?.aspectRatio,
      });
    }

    const runId = message.runId;
    const live = isRunning && run?.id === runId;
    const tail =
      runId && !live && messages[lastIndex + 1]?.runId !== runId ? crew.tail.get(runId) : undefined;
    // Keyed by the line it follows: one turn's lines interleaved with another's draw it again.
    if (runId && tail?.length) {
      rows.push({ kind: 'crew', key: `crew:${lastMessage.id}`, agents: tail });
    }
  }

  return [...rows, ...liveRows(input, { placed, crew, call })];
}
