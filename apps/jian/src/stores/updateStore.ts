import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type Status = 'idle' | 'checking' | 'current' | 'available' | 'error';

/** The release channel belongs to this desktop installation. A check is never persisted. */
export const useUpdateStore = create<{
  previews: boolean;
  request: number;
  status: Status;
  setPreviews: (previews: boolean) => void;
  checkNow: () => void;
}>()(
  persist(
    (set) => ({
      previews: false,
      request: 0,
      status: 'idle',
      setPreviews: (previews) => set({ previews }),
      checkNow: () => set(({ request }) => ({ request: request + 1, status: 'checking' })),
    }),
    { name: 'jian-updates', partialize: ({ previews }) => ({ previews }) },
  ),
);
