'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, SearchX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Action,
  EmptyState,
  Picker,
  PickerRow,
  Skeleton,
  SkeletonLine,
  SkeletonRegion,
} from '../../kit';
import type { GatewayApi, SessionChange } from '../../lib/api';
import { GatewayAnswer } from '../../lib/api/result';
import { subscribe } from '../../lib/events';
import { keys } from '../../lib/query/keys';
import { refresh } from '../../lib/query/refresh';
import { useCrew } from '../../lib/stores/crew';
import { useReading } from '../../lib/stores/reading';
import { ChangedFiles, type ListedFile, useFileDiffs } from './changes-list';
import { DiffSkeleton, FileDiff } from './code-change';
import { useDrawerFocus } from './crew';
import { InspectorBody } from './inspector';
import { InspectorContent } from './inspector-host';

type DrawerApi = Pick<GatewayApi, 'sessionChanges' | 'timeline'> &
  Partial<Pick<GatewayApi, 'sessionWorktrees'>>;

/**
 * How often an open list asks again, in ms. Events tell of what the agent changes; only asking
 * notices what changed outside it, as the owner editing the same checkout.
 */
const READ_AGAIN_MS = 10_000;
/** How long a burst of events is gathered into one read, in ms. */
const GATHER_MS = 500;
const NO_LARGE_FILES = new Set<string>();
/**
 * The files a conversation without a readable checkout changed, from its saved diffs: each file
 * once, with its latest change, the latest first. Only what went through has a diff to show.
 */
function savedFiles(timeline: Awaited<ReturnType<DrawerApi['timeline']>>): ListedFile[] {
  const files = new Map<string, ListedFile>();

  for (const { runId, steps } of timeline) {
    for (const step of steps) {
      if (step.status !== 'done' || !step.diff) continue;
      // Taken out first, so a file changed again moves to where its latest change belongs.
      files.delete(step.diff.path);
      files.set(step.diff.path, {
        path: step.diff.path,
        status: step.diff.created ? 'added' : 'modified',
        diff: step.diff,
        runId,
        toolCallId: step.toolCallId,
      });
    }
  }

  return [...files.values()].reverse();
}

/** Any part of the path or of the one it was renamed from, whatever its case. */
const matches = (file: SessionChange, words: string) =>
  file.path.toLowerCase().includes(words) || file.previousPath?.toLowerCase().includes(words);

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'The changes could not be read.';
}

/**
 * The gateway answered that it cannot read this checkout: an older gateway, a conversation with
 * none, or a machine that is offline (503). Trying again now will not change that, and what its
 * turns saved is still worth reading; the list is asked again on its own and takes over once it
 * answers. A dropped connection or a failed read is different: a saved diff would pass for the
 * current file.
 */
const cannotRead = (error: unknown) =>
  error instanceof GatewayAnswer &&
  (error.status === 404 || error.status === 409 || error.status === 503);

/** A read that failed and may yet work: what happened, and a way to ask again. */
function Trouble({ query }: { query: { error: unknown; refetch: () => unknown } }) {
  return (
    <div className="grid justify-items-start gap-1 pt-2">
      <p className="text-sm font-medium text-ink">Could not read the changes</p>
      <p role="alert" className="text-sm text-muted">
        {messageOf(query.error)}
      </p>
      <div className="pt-2">
        <Action tone="outline" size="small" onClick={() => void query.refetch()}>
          Try again
        </Action>
      </div>
    </div>
  );
}

/** The rows of changed files, with their widths varied so they read as paths. */
function ListSkeleton() {
  return (
    <SkeletonRegion label="Loading changed files…" className="grid gap-1.5 pt-2">
      {['w-3/5', 'w-4/5', 'w-1/2', 'w-2/3'].map((width) => (
        <div key={width} className="flex items-center gap-2 px-2.5 py-2">
          <Skeleton className="size-3.5 shrink-0" />
          <div className="min-w-0 flex-1 text-xs">
            <SkeletonLine className={width} />
          </div>
          <Skeleton className="h-4 w-14 shrink-0 rounded-full" />
        </div>
      ))}
    </SkeletonRegion>
  );
}

/**
 * The Inspector's Changes tab, laid out as a pull request's Changes: every changed file's diff in
 * one list, filtered from the Inspector toolbar. A project reads its current checkout; without
 * one, the diffs are those the conversation's turns saved. One file opened from
 * a run summary, or one deleted, shows alone, the way its link asked for it.
 */
export function ChangesDrawer({ api, profileId }: { api: DrawerApi; profileId: string }) {
  const tabs = useCrew((state) => state.tabs);
  const following = useCrew((state) => state.following);
  const machineId = useCrew((state) => state.machineId);
  const closer = useRef<HTMLButtonElement>(null);
  const wrap = useReading((state) => state.wrap);
  const filter = useCrew((state) => state.changesFilter);
  const setToolbarLeading = useCrew((state) => state.setChangesToolbarLeading);
  const lastFilter = useRef(filter);
  const [picked, setPicked] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [allowLargeFiles, setAllowLargeFiles] = useState<Set<string>>(() => new Set());
  const client = useQueryClient();
  const tab = tabs.find((item) => item.kind === 'changes' && item.key === following);
  const sessionId = tab?.kind === 'changes' ? tab.sessionId : undefined;
  const resetLargeFor = useRef(sessionId);
  const projectId = tab?.kind === 'changes' ? tab.projectId : undefined;
  const runId = tab?.kind === 'changes' ? tab.runId : undefined;
  const toolCallId = tab?.kind === 'changes' ? tab.toolCallId : undefined;
  const path = tab?.kind === 'changes' ? tab.path : undefined;
  const folder = tab?.kind === 'changes' ? tab.folder : undefined;
  const choose = useCallback(
    (file?: ListedFile, opener?: HTMLElement | null) =>
      useCrew.getState().showChanges({
        path: file?.path,
        runId: file?.runId,
        toolCallId: file?.toolCallId,
        folder,
        opener,
      }),
    [folder],
  );

  // A worktree is read like a project's checkout, on the gateway's disk or through the machine it
  // is on. Only those where the conversation works are read unasked, as the gateway picks them;
  // a machine conversation's gateway worktrees are offered by name, since its tools no longer
  // work there, and one on a machine it no longer targets is not read at all. An older gateway
  // answers none, and one that cannot reach the machine says so, which leaves the timeline.
  const worktrees = useQuery({
    queryKey: keys.sessionWorktrees(profileId, sessionId ?? ''),
    queryFn: async () => (await api.sessionWorktrees?.(profileId, sessionId ?? '')) ?? [],
    enabled: Boolean(sessionId),
  });
  const place = machineId ?? 'gateway';
  const allWorktrees = worktrees.data ?? [];
  const atPlace = useMemo(
    () => allWorktrees.filter((item) => item.place === place),
    [allWorktrees, place],
  );
  const left = useMemo(
    () => (machineId ? allWorktrees.filter((item) => item.place === 'gateway') : []),
    [allWorktrees, machineId],
  );
  const here = useMemo(() => [...atPlace, ...left], [atPlace, left]);
  // The one chosen; until then the first where the conversation works, so the list never waits
  // on an answer. With none there, nothing is named and the gateway reads the machine's clone.
  const worktree = here.find((item) => item.name === picked)?.name ?? atPlace[0]?.name;
  // What is read when no worktree is named, offered beside the gateway's left-behind ones.
  const unnamed =
    machineId && !atPlace.length && left.length
      ? projectId
        ? "The project's checkout on the machine"
        : 'What this conversation saved'
      : undefined;
  const toolbarPicker = useMemo(() => {
    if (here.length <= 1 && !unnamed) return undefined;
    return (
      <Picker
        label="Worktree"
        open={picking}
        onOpenChange={setPicking}
        trigger={
          <>
            <GitBranch size={12} aria-hidden="true" />
            <span className="truncate">{worktree ?? unnamed}</span>
          </>
        }
      >
        {unnamed && (
          <PickerRow
            label={unnamed}
            selected={!worktree}
            onPick={() => {
              setPicked(undefined);
              setPicking(false);
              if (path) choose();
            }}
          />
        )}
        {here.map((item) => (
          <PickerRow
            key={item.name}
            label={item.name}
            detail={`${item.branch} → ${item.base}`}
            selected={item.name === worktree}
            onPick={() => {
              setPicked(item.name);
              setPicking(false);
              if (path) choose();
            }}
          />
        ))}
      </Picker>
    );
  }, [here, unnamed, picking, worktree, path, choose]);
  // Asking before the worktrees are known would be refused when there are several.
  const known = !worktrees.isPending;
  const readable = Boolean(projectId || worktree || folder);

  const listing = useQuery({
    queryKey: keys.sessionChanges(profileId, sessionId ?? '', undefined, worktree, folder),
    queryFn: () =>
      api.sessionChanges(profileId, sessionId ?? '', undefined, undefined, worktree, folder),
    enabled: Boolean(sessionId && readable && known),
    refetchInterval: READ_AGAIN_MS,
    refetchOnWindowFocus: true,
  });
  const selected = useQuery({
    queryKey: keys.sessionChanges(profileId, sessionId ?? '', path, worktree, folder),
    queryFn: () =>
      api.sessionChanges(profileId, sessionId ?? '', path, undefined, worktree, folder),
    enabled: Boolean(
      sessionId && readable && path && listing.data?.files.some((file) => file.path === path),
    ),
    refetchInterval: READ_AGAIN_MS,
    refetchOnWindowFocus: true,
  });
  const pathIsCurrent = Boolean(listing.data?.files.some((file) => file.path === path));
  const unreadable = Boolean(readable && !listing.data && cannotRead(listing.error));
  // Reads the checkout as it is now; otherwise, what the conversation's turns saved is all there is.
  const live = Boolean(readable && !unreadable);
  const needsHistory = Boolean(
    sessionId && runId && path && (!live || (listing.isSuccess && !pathIsCurrent)),
  );
  const history = useQuery({
    // Named by its turn: a conversation's timeline otherwise covers only its latest turns, and a
    // link from an older one would call a diff that was saved unavailable.
    queryKey: [...keys.sessionTimeline(profileId, sessionId ?? ''), runId],
    queryFn: () => api.timeline(profileId, sessionId ?? '', runId ? [runId] : undefined),
    enabled: needsHistory,
  });
  // A conversation with no readable checkout has only its saved turn diffs to list.
  const saved = useQuery({
    queryKey: keys.sessionTimeline(profileId, sessionId ?? ''),
    queryFn: () => api.timeline(profileId, sessionId ?? ''),
    enabled: Boolean(sessionId && known && !live && !path),
  });
  const recordedStep = needsHistory
    ? history.data
        ?.find((timeline) => timeline.runId === runId)
        ?.steps.find(
          (step) => (!toolCallId || step.toolCallId === toolCallId) && step.diff?.path === path,
        )
    : undefined;
  const recorded: SessionChange | undefined = recordedStep?.diff
    ? {
        path: recordedStep.diff.path,
        diff: recordedStep.diff,
        status: recordedStep.diff.created ? 'added' : 'modified',
      }
    : undefined;
  const current = pathIsCurrent ? selected.data?.files[0] : undefined;
  const file = current?.diff || current?.unavailable ? current : recorded;
  const opened = Boolean(sessionId);
  useEffect(() => {
    if (resetLargeFor.current === sessionId) return;
    resetLargeFor.current = sessionId;
    setAllowLargeFiles(new Set());
  }, [sessionId]);
  const activeLargeFiles = resetLargeFor.current === sessionId ? allowLargeFiles : NO_LARGE_FILES;
  const listed = live ? listing : saved;
  // Reads wait while the gateway is away, with nothing on the way: an outline would never end.
  const held = [worktrees, listed, selected, history].some(
    (query) => !query.data && query.fetchStatus === 'paused',
  );
  const truncated = Boolean(live && listing.data?.truncated);
  const files: ListedFile[] = live ? (listing.data?.files ?? []) : savedFiles(saved.data ?? []);
  const words = filter.trim().toLowerCase();
  const shown = words ? files.filter((item) => matches(item, words)) : files;
  const { diffs, retryLarge } = useFileDiffs({
    api,
    profileId,
    sessionId: sessionId ?? '',
    worktree,
    folder,
    files,
    allowLargeFiles: activeLargeFiles,
    // A file opened alone reads only its own diff, as before the list was asked for.
    live: live && !path,
  });

  useEffect(() => {
    if (tab?.kind !== 'changes') return;
    setToolbarLeading(toolbarPicker);
    return () => setToolbarLeading(undefined);
  }, [tab?.kind, toolbarPicker, setToolbarLeading]);

  useEffect(() => {
    if (lastFilter.current !== filter && path && filter) choose();
    lastFilter.current = filter;
  }, [filter, path, choose]);

  useDrawerFocus(opened ? following : undefined, closer);

  // What the agent does changes the files: read again as its conversation moves, with nothing to
  // press. An event names its conversation only when it can, so one that names none counts.
  useEffect(() => {
    if (!sessionId) return;
    let timer: ReturnType<typeof setTimeout>;
    const stop = subscribe((event) => {
      if (!event.type.startsWith('run.') && !event.type.startsWith('session.')) return;
      const about = (event.data as { sessionId?: string } | undefined)?.sessionId;
      if (about && about !== sessionId) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void refresh(client, keys.sessionChanges(profileId, sessionId));
        void refresh(client, keys.sessionTimeline(profileId, sessionId));
      }, GATHER_MS);
    });

    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [client, profileId, sessionId]);

  if (tab?.kind !== 'changes' || !sessionId) return null;
  const list = listed.isPending ? (
    <ListSkeleton />
  ) : listed.isError && !listed.data ? (
    <Trouble query={listed} />
  ) : files.length === 0 ? (
    <p className="pt-3 text-sm text-muted">
      {live
        ? 'No uncommitted changes in this checkout.'
        : 'No file changes were saved in this conversation.'}
    </p>
  ) : shown.length ? (
    <ChangedFiles
      files={shown}
      total={files.length}
      diffs={diffs}
      allowLargeFiles={activeLargeFiles}
      onLoadLarge={(file) => setAllowLargeFiles((current) => new Set(current).add(file))}
      onRetryLarge={retryLarge}
    />
  ) : (
    <div className="grid min-h-full place-items-center px-(--inspector-inset)">
      <div className="w-full max-w-md">
        <EmptyState
          icon={<SearchX size={18} aria-hidden="true" />}
          title="No files found"
          description={`No changed files match “${filter.trim()}”.${truncated ? ' It may be beyond what is listed, since this list is cut short.' : ''}`}
          surface={false}
        />
      </div>
    </div>
  );

  return (
    <InspectorContent>
      <aside className="crew-drawer" aria-label="Changes" data-wrap={wrap || undefined}>
        <InspectorBody flush className="changes-state">
          {unreadable && (
            <p className="pt-2 text-xs text-muted">
              Showing what this conversation saved. {messageOf(listing.error)}
            </p>
          )}
          {held ? (
            <p role="status" className="pt-3 text-sm text-muted">
              Waiting for the gateway to answer.
            </p>
          ) : live ? (
            path ? (
              <div className="changes-state grid gap-3 pt-2">
                {listing.isPending ? (
                  <DiffSkeleton />
                ) : listing.isError && !listing.data ? (
                  <Trouble query={listing} />
                ) : !file && (selected.isFetching || (needsHistory && history.isFetching)) ? (
                  <DiffSkeleton />
                ) : needsHistory && history.isError && !file ? (
                  <Trouble query={history} />
                ) : file?.unavailable ? (
                  <p className="text-sm text-muted">{file.unavailable}</p>
                ) : file?.diff ? (
                  <div>
                    <FileDiff key={path} diff={file.diff} open flat />
                  </div>
                ) : needsHistory && history.isSuccess ? (
                  <p className="text-sm text-muted">
                    This file is no longer changed in the current checkout, and its saved diff is
                    unavailable.
                  </p>
                ) : selected.isError ? (
                  <Trouble query={selected} />
                ) : !pathIsCurrent ? (
                  <p className="text-sm text-muted">
                    This file is no longer changed in the current checkout.
                  </p>
                ) : null}
              </div>
            ) : (
              list
            )
          ) : path ? (
            <div className="changes-state grid gap-3 pt-2">
              {!recorded?.diff && history.isFetching ? (
                <DiffSkeleton />
              ) : history.isError ? (
                <Trouble query={history} />
              ) : recorded?.diff ? (
                <div>
                  <FileDiff key={path} diff={recorded.diff} open flat />
                </div>
              ) : (
                <p className="text-sm text-muted">The saved diff for this file is unavailable.</p>
              )}
            </div>
          ) : (
            list
          )}
        </InspectorBody>
      </aside>
    </InspectorContent>
  );
}
