'use client';

import { useQueries, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { Action } from '../../kit';
import type { GatewayApi, SessionChange } from '../../lib/api';
import { keys } from '../../lib/query/keys';
import { FileDiff, FileKindIcon, FilePath } from './code-change';

/** Diffs open at once when this few files changed, as a pull request's do. */
const OPEN_FILES = 3;
/**
 * The most files whose diffs are read, each its own request: a checkout with more lists the rest
 * by name. Up to 2000 can be listed, and reading all of them would hold the gateway for each.
 */
const MAX_DIFFS = 100;

/** A row of the list: where it was saved too, when it is a run's diff and not the checkout's. */
export type ListedFile = SessionChange & { runId?: string; toolCallId?: string };

type Read = { change?: SessionChange; failed?: string; loading?: boolean };

/**
 * Each listed file's diff, read from the checkout as it is now; a saved one already has its own.
 * They are read again as the list is, when the agent works and the window comes back. The figures
 * are given only once every file is read, so they are never a part passing for the whole.
 */
export function useFileDiffs({
  api,
  profileId,
  sessionId,
  worktree,
  folder,
  files,
  live,
  allowLargeFiles,
}: {
  api: Pick<GatewayApi, 'sessionChanges'>;
  profileId: string;
  sessionId: string;
  worktree: string | undefined;
  folder: string | undefined;
  files: ListedFile[];
  live: boolean;
  allowLargeFiles: Set<string>;
}) {
  const client = useQueryClient();
  const read = files.slice(0, MAX_DIFFS);
  const results = useQueries({
    queries: read.map((file) => ({
      queryKey: keys.sessionChanges(
        profileId,
        sessionId,
        file.path,
        worktree,
        folder,
        allowLargeFiles.has(file.path),
      ),
      queryFn: () =>
        api.sessionChanges(
          profileId,
          sessionId,
          file.path,
          undefined,
          worktree,
          folder,
          allowLargeFiles.has(file.path),
        ),
      enabled: live && !file.diff,
      refetchOnWindowFocus: true,
    })),
  });
  const diffs = new Map<string, Read>();
  read.forEach((file, index) => {
    const result = results[index];
    if (file.diff || !live) {
      diffs.set(file.path, { change: file });
      return;
    }
    diffs.set(file.path, {
      change: result?.data?.files[0],
      loading: result?.isFetching && !result.data,
      ...(result?.isError && !result.data
        ? {
            failed:
              result.error instanceof Error ? result.error.message : 'The diff could not be read.',
          }
        : {}),
    });
  });
  const complete = files.length <= MAX_DIFFS && read.every((file) => diffs.get(file.path)?.change);
  const totals = complete
    ? read.reduce(
        (sum, file) => {
          const diff = diffs.get(file.path)?.change?.diff;
          return {
            additions: sum.additions + (diff?.additions ?? 0),
            deletions: sum.deletions + (diff?.deletions ?? 0),
          };
        },
        { additions: 0, deletions: 0 },
      )
    : undefined;

  const retryLarge = (path: string) =>
    client.invalidateQueries({
      queryKey: keys.sessionChanges(profileId, sessionId, path, worktree, folder, true),
    });
  return { diffs, totals, retryLarge };
}

/**
 * What changed, as a pull request's Changes shows it: each file's diff laid into the panel, folded
 * or open, with a mark to say it has been looked at. Large files disclose a load action when
 * expanded.
 */
export function ChangedFiles({
  files,
  total,
  diffs,
  reviewScope,
  allowLargeFiles,
  onLoadLarge,
  onRetryLarge,
}: {
  files: ListedFile[];
  /** How many files changed in all, filtered or not: few enough, and every diff starts open. */
  total: number;
  diffs: Map<string, Read>;
  reviewScope?: string;
  allowLargeFiles: Set<string>;
  onLoadLarge: (path: string) => void;
  onRetryLarge: (path: string) => void;
}) {
  return (
    <div className="grid grid-cols-1">
      {files.map((file) => {
        const read = diffs.get(file.path);
        const diff = read?.change?.diff;
        if (diff) {
          return (
            <FileDiff
              key={file.path}
              diff={diff}
              open={total <= OPEN_FILES || allowLargeFiles.has(file.path)}
              flat
              reviewScope={reviewScope}
            />
          );
        }
        const tooLarge =
          read?.change?.unavailable === 'The file is too large to display.' ||
          (allowLargeFiles.has(file.path) && (read?.loading || read?.failed));
        if (tooLarge) {
          return (
            <LargeFileRow
              key={file.path}
              path={file.path}
              loading={Boolean(read?.loading)}
              error={
                read?.failed ??
                (allowLargeFiles.has(file.path) && read?.change?.unavailable
                  ? 'This file still exceeds the 2 MB per-side limit.'
                  : undefined)
              }
              loaded={allowLargeFiles.has(file.path)}
              retryable={Boolean(read?.failed)}
              onLoad={() => onLoadLarge(file.path)}
              onRetry={() => onRetryLarge(file.path)}
            />
          );
        }
        return (
          <p key={file.path} className="code-diff-unshown">
            <FilePath path={file.path} truncate />
            <span className="ml-auto shrink-0 font-sans text-xs text-muted">
              {!read
                ? `Not shown: more than ${MAX_DIFFS} files changed`
                : (read.failed ??
                  read.change?.unavailable ??
                  (read.change ? 'No text diff' : 'Loading…'))}
            </span>
          </p>
        );
      })}
    </div>
  );
}

function LargeFileRow({
  path,
  loading,
  error,
  loaded,
  retryable,
  onLoad,
  onRetry,
}: {
  path: string;
  loading: boolean;
  error?: string;
  loaded: boolean;
  retryable: boolean;
  onLoad: () => void;
  onRetry: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="code-diff-unshown code-diff-large" data-expanded={open || undefined}>
      <button
        type="button"
        className="code-diff-large-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDown size={14} className="code-diff-chevron" aria-hidden="true" />
        <FileKindIcon path={path} />
        <FilePath path={path} truncate />
      </button>
      {open && (
        <div className="code-diff-large-detail">
          <p>
            {error ??
              'This file is too large to display. Load it anyway to compare up to 2 MB per side.'}
          </p>
          {(!loaded || retryable) && (
            <Action
              tone="quiet"
              size="small"
              busy={loading}
              disabled={loading}
              onClick={loaded ? onRetry : onLoad}
            >
              {retryable ? 'Retry' : 'Load anyway'}
            </Action>
          )}
        </div>
      )}
    </div>
  );
}
