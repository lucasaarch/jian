'use client';

import { onlineManager } from '@tanstack/react-query';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Run } from '../../../lib/api';
import { ComposerNotice } from '../trouble';

// Keep only execution IDs on this device. A new failure in the same chat still needs attention.
const useDismissedRuns = create<{ ids: string[]; dismiss: (id: string) => void }>()(
  persist(
    (set) => ({
      ids: [],
      dismiss: (id) => set(({ ids }) => ({ ids: [...ids, id].slice(-1000) })),
    }),
    { name: 'jian:dismissed-runs' },
  ),
);

/** What a turn that went wrong is called, and what is said when the gateway kept no reason. */
const troubles = {
  failed: 'Agent encountered an error',
  interrupted: 'The agent was interrupted',
  cancelled: 'The run was cancelled',
} as const;
const fallbacks = {
  failed: 'This run hit an unexpected error.',
  interrupted: 'It stopped before it finished.',
  cancelled: '',
} as const;

const troubleOf = (run: Run | undefined) =>
  run && Object.hasOwn(troubles, run.status) ? (run.status as keyof typeof troubles) : undefined;

/**
 * What sits just above the composer: errors, a conversation that may be out of date, a turn that
 * went wrong. It floats with the composer over the end of the conversation. The dots already say
 * the agent is working; a card speaks only when something went wrong.
 */
export function Tray({
  loading,
  error,
  behind,
  toolsUnread,
  run,
  deciding,
  onReload,
  onRetry,
  retryRun,
}: {
  loading: boolean;
  error: string;
  behind: boolean;
  toolsUnread: boolean;
  run?: Run;
  deciding: boolean;
  /** Reads the conversation again; `cover` shows it loading meanwhile. */
  onReload: (cover: boolean) => void;
  /** Runs a turn that failed again. */
  onRetry: (run: Run) => void;
  retryRun?: (run: Run) => Promise<unknown>;
}) {
  const dismissed = useDismissedRuns((state) => Boolean(run && state.ids.includes(run.id)));
  const trouble = troubleOf(run);
  const retries = Boolean(retryRun) && run?.status !== 'cancelled';

  return (
    <div className="history-tray">
      {error && (
        <ComposerNotice
          title="The conversation could not be loaded"
          detail={error}
          action="Try again"
          onAction={() => onReload(true)}
        />
      )}
      {/* The reader tries these again on its own: there is nothing to press. */}
      {!loading && !error && (toolsUnread || (behind && onlineManager.isOnline())) && (
        <ComposerNotice
          title={behind ? 'This conversation may be out of date' : 'Some tools could not be read'}
          detail={
            behind
              ? 'The latest read failed. Catching up on its own…'
              : 'Some of what the agent did may be missing here. Reading it again on its own…'
          }
        />
      )}
      {run && trouble && !dismissed && (
        <ComposerNotice
          title={troubles[trouble]}
          kind={trouble === 'cancelled' ? 'cancelled' : 'error'}
          detail={`${run.error ?? fallbacks[trouble]}${
            retries ? ' Retry or send a follow-up below.' : ''
          }`}
          {...(retries ? { action: 'Retry', busy: deciding, onAction: () => onRetry(run) } : {})}
          onClose={() => useDismissedRuns.getState().dismiss(run.id)}
        />
      )}
    </div>
  );
}
