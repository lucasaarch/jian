import { useQuery } from '@tanstack/react-query';
import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  UserRound,
} from 'lucide-react';
import { useState } from 'react';
import { keys } from '../../hooks/threadKeys';
import { getPluginPage } from '../../platform/pluginsApi';
import { SidebarGroup } from '../sidebar/SidebarGroup';
import { SidebarItem } from '../sidebar/SidebarItem';
import {
  type PullRequestLayout,
  type PullRequestSectionSelection,
  pullRequestSections,
} from './pullRequestFilters';

type PullRequest = {
  number: number;
  title: string;
  url: string;
  repository: string;
  author: string;
  avatarUrl: string;
  updatedAt: string;
  state?: 'open' | 'closed' | 'merged' | string;
  draft?: boolean;
  merged?: boolean;
};

/** The GitHub pull request inbox and its section controls. */
export function GitHubSidebar({
  gatewayUrl,
  layout,
  sections,
  onOpenPull,
}: {
  gatewayUrl: string;
  layout: PullRequestLayout;
  sections: PullRequestSectionSelection;
  onOpenPull: (repository: string, number: number) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    authored: true,
    'my-review': true,
    'team-review': true,
  });
  const visibleSections = pullRequestSections.filter(({ id }) => sections[id]);
  const result = useQuery({
    queryKey: [
      ...keys.plugins(gatewayUrl),
      'page',
      'github',
      'pull-requests',
      visibleSections.map(({ id }) => id),
    ],
    queryFn: () =>
      getPluginPage(gatewayUrl, 'github', 'pull-requests', {
        sections: visibleSections.map(({ id }) => id).join(','),
      }),
    enabled: visibleSections.length > 0,
  });

  const pullsIn = (section: string) => {
    const seen = new Set<string>();
    return (result.data?.accounts ?? []).flatMap(({ data }) => {
      const pulls = data?.sections?.[section];
      return Array.isArray(pulls)
        ? (pulls as PullRequest[]).filter((pull) => {
            if (seen.has(pull.url)) return false;
            seen.add(pull.url);
            return true;
          })
        : [];
    });
  };

  return (
    <nav
      aria-label="Pull request sections"
      className="under-toolbar grid min-h-0 flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none"
    >
      {result.isError ? (
        <p role="status" className="px-2.5 py-2 text-sm text-muted">
          Could not load pull requests. Check the GitHub connection and try again.
        </p>
      ) : null}
      {visibleSections.map(({ id, label }) => {
        const pulls = pullsIn(id);
        const open = expanded[id] ?? true;
        return (
          <SidebarGroup
            key={id}
            title={label}
            collapsible
            open={open}
            onOpenChange={(next) => setExpanded((current) => ({ ...current, [id]: next }))}
          >
            {result.isPending ? (
              <p className="px-2.5 py-2 text-sm text-muted">Loading pull requests…</p>
            ) : pulls.length > 0 ? (
              pulls.map((pull) => (
                <PullRequestRow
                  key={pull.url}
                  pull={pull}
                  layout={layout}
                  onOpen={() => onOpenPull(pull.repository, pull.number)}
                />
              ))
            ) : id === 'authored' || id === 'my-review' ? (
              result.data?.identity ? (
                <p className="px-2.5 py-2 text-sm text-muted">No pull requests here.</p>
              ) : (
                <p className="px-2.5 py-2 text-sm text-muted">
                  Connect GitHub on your personal account to identify your pull requests.
                </p>
              )
            ) : (
              <p className="px-2.5 py-2 text-sm text-muted">No pull requests here.</p>
            )}
          </SidebarGroup>
        );
      })}
    </nav>
  );
}

function PullRequestRow({
  pull,
  layout,
  onOpen,
}: {
  pull: PullRequest;
  layout: 'compact' | 'detailed';
  onOpen: () => void;
}) {
  const status =
    pull.merged || pull.state === 'merged'
      ? { label: 'Merged', Icon: GitMerge, color: 'text-violet-500 dark:text-violet-400' }
      : pull.draft
        ? { label: 'Draft', Icon: GitPullRequestDraft, color: 'text-muted' }
        : pull.state === 'closed'
          ? { label: 'Closed', Icon: GitPullRequestClosed, color: 'text-bad' }
          : { label: 'Open', Icon: GitPullRequest, color: 'text-good' };
  const StatusIcon = status.Icon;

  return (
    <SidebarItem
      onClick={onOpen}
      title={`${pull.repository}#${pull.number}`}
      className="h-auto items-start py-2 leading-5"
    >
      <span className="grid min-w-0 flex-1 gap-1">
        <span className={layout === 'compact' ? 'line-clamp-1' : 'line-clamp-2'}>{pull.title}</span>
        {layout === 'detailed' ? (
          <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
            {pull.avatarUrl ? (
              <img
                src={pull.avatarUrl}
                alt=""
                className="size-5 shrink-0 rounded-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-glass-hover text-muted">
                <UserRound size={13} aria-hidden="true" />
              </span>
            )}
            <span className="min-w-0 truncate">{pull.author}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={pull.updatedAt} className="shrink-0">
              {relativeTime(pull.updatedAt)}
            </time>
          </span>
        ) : (
          <span className="truncate text-xs text-muted">{pull.repository}</span>
        )}
      </span>
      <span title={`${status.label} pull request`} className={`mt-1 shrink-0 ${status.color}`}>
        <StatusIcon size={16} aria-hidden="true" />
      </span>
    </SidebarItem>
  );
}

function relativeTime(date: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 1000));
  const ranges: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, 'second'],
    [60, 'minute'],
    [24, 'hour'],
    [30, 'day'],
    [12, 'month'],
  ];
  let value = seconds;
  let unit: Intl.RelativeTimeFormatUnit = 'second';
  for (const [size, next] of ranges) {
    if (value < size) break;
    value = Math.floor(value / size);
    unit = next;
  }
  return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(-value, unit);
}
