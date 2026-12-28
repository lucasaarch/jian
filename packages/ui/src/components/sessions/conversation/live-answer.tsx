'use client';

import type { RunProgress } from '@jian/contracts';
import { useShallow } from 'zustand/react/shallow';
import type { Profile, Run, ToolStep } from '../../../lib/api';

import { LiveThought } from '../progress';
import { progressOf, type Side, spentOf } from './live-text';
import { useConversation } from './store';

/**
 * The working line of a turn at work, with the tools since it last said something. It reads
 * only what the line shows from the progress, so the text growing never draws it again.
 */
export function LiveWork({
  agent,
  runId,
  side,
  status,
  createdAt,
  steps,
}: {
  agent?: Pick<Profile, 'name' | 'avatar'>;
  runId?: string;
  side: Side;
  status: Run['status'];
  createdAt: string;
  steps: ToolStep[];
}) {
  const now = useConversation(
    useShallow((state) => {
      const progress = progressOf(state, runId, side);
      return {
        phase: progress?.phase,
        tool: progress?.tool,
        server: progress?.mcp?.server,
        serverTool: progress?.mcp?.tool,
        writing: Boolean(progress?.text) && !spentOf(state, runId, side),
        retries: progress?.reconnecting?.attempts,
        retryAt: progress?.reconnecting?.nextAt,
        retryReason: progress?.reconnecting?.reason,
        working: progress?.queued?.working,
        slots: progress?.queued?.slots,
      };
    }),
  );
  const progress: RunProgress | undefined = now.phase && {
    phase: now.phase,
    ...(now.tool ? { tool: now.tool } : {}),
    ...(now.server && now.serverTool ? { mcp: { server: now.server, tool: now.serverTool } } : {}),
    // Whether text is under way is all the line needs of it: the words are LiveAnswer's.
    text: now.writing ? '…' : '',
    steps: 0,
    ...(now.retries && now.retryAt
      ? {
          reconnecting: {
            attempts: now.retries,
            nextAt: now.retryAt,
            reason: now.retryReason ?? '',
          },
        }
      : {}),
    ...(now.working !== undefined && now.slots
      ? { queued: { working: now.working, slots: now.slots } }
      : {}),
    updatedAt: createdAt,
  };

  return <LiveThought agent={agent} run={{ status, createdAt, progress }} steps={steps} />;
}
