import type { ThreadSummary } from '@jian/protocol';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface SeenStore {
  /** What was said before the app was first opened here is no news. */
  since: string;
  /** The newest message of each conversation that was looked at. */
  seen: Record<string, string>;
  look: (thread: Pick<ThreadSummary, 'id' | 'lastMessageAt'>) => void;
}

/** What has been read on this device: the gateway does not keep it. */
export const useSeenStore = create<SeenStore>()(
  persist(
    (set) => ({
      since: new Date().toISOString(),
      seen: {},
      look: ({ id, lastMessageAt }) =>
        set((state) =>
          lastMessageAt && lastMessageAt > (state.seen[id] ?? '')
            ? { seen: { ...state.seen, [id]: lastMessageAt } }
            : state,
        ),
    }),
    { name: 'jian-seen' },
  ),
);

export const isUnread = (
  { since, seen }: Pick<SeenStore, 'since' | 'seen'>,
  { id, lastMessageAt }: ThreadSummary,
) => lastMessageAt !== null && lastMessageAt > (seen[id] ?? since);
