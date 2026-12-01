import type { ActivityKind, AttachmentView } from '@jian/protocol';
import { create } from 'zustand';
import type { PendingFile } from '../lib/files';
import type { Connection } from '../platform/gatewaySocket';

/** A message on its way: what was written, until the gateway has it. */
export interface Outgoing {
  clientKey: string;
  text: string;
  files: AttachmentView[];
  error: string | null;
}

export interface Speech {
  key: string;
  text: string;
  /** The message it became. */
  messageId: string | null;
}

/** Whether something is being said, and is not a message yet. */
export const isTalking = (speech: Speech | undefined) =>
  speech?.messageId === null && speech.text.trim() !== '';

/** What is over says so for a while, and goes. */
const SAID_FOR_MS = 6_000;
const passing: ActivityKind[] = [
  'summarized',
  'nothing_to_summarize',
  'not_summarized',
  'standard_speed',
];
const fading = new Map<string, number>();

interface ChatStore {
  connection: Connection;
  drafts: Record<string, string>;
  outbox: Record<string, Outgoing[]>;
  /** The files of what is being written. By thread. */
  files: Record<string, PendingFile[]>;
  /** What an agent is saying right now, before the whole message comes. By thread. */
  speech: Record<string, Speech>;
  /** The messages that were heard as they were said, and under what key. */
  voiced: Record<string, string>;
  /** What an agent began or ended in a thread, besides saying things. */
  doing: Record<string, ActivityKind>;
  /** What its calls are for, in its own words. By thread. */
  tasks: Record<string, string>;
  setConnection: (connection: Connection) => void;
  setDraft: (threadId: string, text: string) => void;
  putFile: (threadId: string, file: PendingFile) => void;
  takeFiles: (threadId: string, keys: string[]) => void;
  put: (threadId: string, outgoing: Outgoing) => void;
  take: (threadId: string, clientKey: string) => void;
  speak: (threadId: string, text: string) => void;
  /** What was being said is a message now. */
  voice: (threadId: string, messageId: string) => void;
  hush: (threadId?: string) => void;
  note: (threadId: string, kind: ActivityKind | null) => void;
  task: (threadId: string, text: string | null) => void;
}

const without = <Value>(record: Record<string, Value>, key: string) => {
  const { [key]: _, ...rest } = record;
  return rest;
};

/** What is of this window and not of the gateway, so a thread left and come back to is as it was. */
export const useChatStore = create<ChatStore>()((set) => ({
  connection: 'connecting',
  drafts: {},
  outbox: {},
  files: {},
  speech: {},
  voiced: {},
  doing: {},
  tasks: {},
  setConnection: (connection) => set({ connection }),
  setDraft: (threadId, text) =>
    set(({ drafts }) => ({
      drafts: text ? { ...drafts, [threadId]: text } : without(drafts, threadId),
    })),
  putFile: (threadId, file) =>
    set(({ files }) => {
      const list = files[threadId] ?? [];
      const known = list.some(({ key }) => key === file.key);
      return {
        files: {
          ...files,
          [threadId]: known
            ? list.map((item) => (item.key === file.key ? file : item))
            : [...list, file],
        },
      };
    }),
  takeFiles: (threadId, keys) =>
    set(({ files }) => ({
      files: {
        ...files,
        [threadId]: (files[threadId] ?? []).filter(({ key }) => !keys.includes(key)),
      },
    })),
  put: (threadId, outgoing) =>
    set(({ outbox }) => {
      const list = outbox[threadId] ?? [];
      const known = list.some(({ clientKey }) => clientKey === outgoing.clientKey);
      return {
        outbox: {
          ...outbox,
          [threadId]: known
            ? list.map((item) => (item.clientKey === outgoing.clientKey ? outgoing : item))
            : [...list, outgoing],
        },
      };
    }),
  take: (threadId, clientKey) =>
    set(({ outbox }) => ({
      outbox: {
        ...outbox,
        [threadId]: (outbox[threadId] ?? []).filter((item) => item.clientKey !== clientKey),
      },
    })),
  speak: (threadId, text) =>
    set(({ speech }) => {
      const before = speech[threadId];
      const now =
        before?.messageId === null
          ? { ...before, text: before.text + text }
          : { key: crypto.randomUUID(), text, messageId: null };
      return { speech: { ...speech, [threadId]: now } };
    }),
  voice: (threadId, messageId) =>
    set(({ speech, voiced }) => {
      const said = speech[threadId];
      if (said?.messageId !== null) return {};
      return {
        speech: { ...speech, [threadId]: { ...said, messageId } },
        voiced: { ...voiced, [messageId]: said.key },
      };
    }),
  hush: (threadId) =>
    set(({ speech }) => ({ speech: threadId === undefined ? {} : without(speech, threadId) })),
  task: (threadId, text) =>
    set(({ tasks }) => ({
      tasks: text === null ? without(tasks, threadId) : { ...tasks, [threadId]: text },
    })),
  note: (threadId, kind) => {
    window.clearTimeout(fading.get(threadId));
    fading.delete(threadId);
    set(({ doing }) => ({
      doing:
        kind === null || kind === 'answering'
          ? without(doing, threadId)
          : { ...doing, [threadId]: kind },
    }));
    if (!kind || !passing.includes(kind)) return;
    const fade = () => set(({ doing }) => ({ doing: without(doing, threadId) }));
    fading.set(threadId, window.setTimeout(fade, SAID_FOR_MS));
  },
}));
