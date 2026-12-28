import type { RunProgress } from '@jian/contracts';
import type { Message } from '../../../lib/api';
import { cleanText } from '../message';
import type { ConversationState } from './store';
import { answers, turnOf } from './turns';

/** What the turn at work is saying, as the store keeps it. */
export type Live = {
  runId: string;
  progress: RunProgress;
  /** The current draft has already been delivered. */
  handed?: true;
  /** Keep earlier drafts for matching late deliveries without clearing newer activity. */
  held?: string[];
};

/**
 * The longest text a progress frame carries: past it, a frame holds the tail and its start moves
 * on as the answer grows.
 */
const PROGRESS_CHARS = 8000;
/** How much of the text told before a tail must find again in the next to be the same answer. */
const TAIL_OVERLAP = 200;

/**
 * Whether the text told now goes on from what was told before, rather than replacing it. A frame
 * that empties or restarts the text means the gateway released what came before as a message.
 */
function continues(before: string, now: string) {
  if (now.startsWith(before)) return true;
  // A capped frame slides: its start is gone, but what ended the last one is still in it.
  return (
    before.length >= PROGRESS_CHARS &&
    now.length >= PROGRESS_CHARS &&
    now.includes(before.slice(-TAIL_OVERLAP))
  );
}

/** Drafts drive activity and delivery detection only. Bubbles use stored messages. */
export function advance(known: Live | undefined, runId: string, progress: RunProgress): Live {
  if (known?.runId !== runId) return { runId, progress };
  const before = known.progress.text;
  const held =
    before.trim() && !continues(before, progress.text)
      ? [...(known.held ?? []), before]
      : known.held;

  return held?.length ? { runId, progress, held } : { runId, progress };
}

/** A cleared or replaced draft signals a possible delivery. */
export const released = (known: Live | undefined, next: Live) =>
  (next.held?.length ?? 0) > (known?.runId === next.runId ? (known.held?.length ?? 0) : 0);

/** Delivery may include more text than the last progress frame. */
const becomes = (message: Message, text: string) => {
  const shown = cleanText(text);
  const said = cleanText(message.content);
  return Boolean(shown) && said.startsWith(shown);
};

/** A stored message retires the matching draft without interrupting newer activity. */
export function handover(
  live: Live | undefined,
  known: Message[],
  messages: Message[],
): Live | undefined {
  if (!live) return undefined;
  const ids = new Set(known.map((message) => message.id));
  const landed = messages.filter(
    (message) => answers(message) && turnOf(message) === live.runId && !ids.has(message.id),
  );
  const held = [...(live.held ?? [])];
  const current = live.progress.text;
  let matched = false;
  let spoken = false;

  for (const message of landed) {
    const at = held.findIndex((text) => becomes(message, text));
    if (at >= 0) held.splice(at, 1);
    else if (!spoken && becomes(message, current)) spoken = true;
    else continue;
    matched = true;
  }
  if (!matched) return undefined;

  return {
    runId: live.runId,
    // The words under way became the answer: the line has nothing of its own until told more.
    progress: spoken ? { ...live.progress, text: '' } : live.progress,
    ...(spoken && !held.length ? { handed: true as const } : {}),
    ...(held.length ? { held } : {}),
  };
}

/** Whose turn a live row follows: this conversation's, or the other agent's answering it. */
export type Side = 'self' | 'call';

/**
 * What a turn is doing now. Its own turn's progress comes with the stream into `live`; the other
 * agent's comes with each read of its run.
 */
export function progressOf(state: ConversationState, runId: string | undefined, side: Side) {
  if (!runId) return undefined;
  if (side === 'call') return state.callRun?.id === runId ? state.callRun.progress : undefined;
  return state.live?.runId === runId ? state.live.progress : undefined;
}

/** Whether a turn's answer already holds these words, cleaned as `said` is. */
const stored = (state: ConversationState, runId: string | undefined, text: string) =>
  state.messages.some(
    (message) =>
      answers(message) && turnOf(message) === runId && cleanText(message.content) === text,
  );

/** A tool phase may still carry the previous draft. */
function piecesOf(state: ConversationState, runId: string | undefined, side: Side) {
  const progress = progressOf(state, runId, side);
  if (!progress) return [];
  const held = side === 'self' ? (state.live?.held ?? []) : [];
  const now = progress.phase === 'tool' ? '' : progress.text;
  return [...held, now].map(cleanText).filter(Boolean);
}

/** A confirmed draft should no longer be announced as being written. */
export function spentOf(state: ConversationState, runId: string | undefined, side: Side) {
  if (!progressOf(state, runId, side)) return false;
  if (side === 'self' && state.live?.handed) return true;
  const pieces = piecesOf(state, runId, side);
  return pieces.length > 0 && pieces.every((text) => stored(state, runId, text));
}
