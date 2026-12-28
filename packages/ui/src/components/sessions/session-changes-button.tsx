'use client';

import { useQuery } from '@tanstack/react-query';
import { GitBranch } from 'lucide-react';
import { Action } from '../../kit';
import type { GatewayApi } from '../../lib/api';
import { keys } from '../../lib/query/keys';
import { useCrew } from '../../lib/stores/crew';

const REFRESH_MS = 10_000;

/** A compact entry to Changes, shown only after the conversation's checkout answers as Git. */
export function SessionChangesButton({
  api,
  profileId,
  sessionId,
  eligible,
  worktree,
  folder,
}: {
  api: Pick<GatewayApi, 'sessionChanges'>;
  profileId: string;
  sessionId: string;
  /** A project or a worktree on the machine this conversation uses. */
  eligible: boolean;
  worktree?: string;
  folder?: string;
}) {
  const changes = useQuery({
    queryKey: keys.sessionChanges(profileId, sessionId, undefined, worktree, folder),
    queryFn: () => api.sessionChanges(profileId, sessionId, undefined, undefined, worktree, folder),
    enabled: eligible,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
  });

  if (!changes.data) return null;

  const count = changes.data.files.length;
  const shown = changes.data.truncated ? `${count}+` : String(count);
  const label = changes.data.truncated
    ? `${count} or more changed files`
    : `${count} changed ${count === 1 ? 'file' : 'files'}`;

  return (
    <Action
      tone="quiet"
      size="small"
      title={`View changes · ${label}`}
      aria-label={`View changes · ${label}`}
      onClick={() => useCrew.getState().showChanges({ folder })}
    >
      <GitBranch size={14} aria-hidden="true" />
      <span className="tabular-nums">{shown}</span>
    </Action>
  );
}
