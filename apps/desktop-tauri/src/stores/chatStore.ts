import { create } from 'zustand';
import type { Connection } from '../platform/gatewaySocket';

/** A message on its way: what was written, until the gateway has it. */
export interface Outgoing {
  clientKey: string;
  text: string;
  error: string | null;
}

interface ChatStore {
  connection: Connection;
  drafts: Record<string, string>;
  outbox: Record<string, Outgoing[]>;
  /** What an agent is saying right now, before the whole message comes. By thread. */
  speech: Record<string, string>;
  setConnection: (connection: Connection) => void;
  setDraft: (threadId: string, text: string) => void;
  put: (threadId: string, outgoing: Outgoing) => void;
  take: (threadId: string, clientKey: string) => void;
  speak: (threadId: string, text: string) => void;
  hush: (threadId?: string) => void;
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
  speech: {},
  setConnection: (connection) => set({ connection }),
  setDraft: (threadId, text) =>
    set(({ drafts }) => ({
      drafts: text ? { ...drafts, [threadId]: text } : without(drafts, threadId),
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
    set(({ speech }) => ({ speech: { ...speech, [threadId]: (speech[threadId] ?? '') + text } })),
  hush: (threadId) =>
    set(({ speech }) => ({ speech: threadId === undefined ? {} : without(speech, threadId) })),
}));
