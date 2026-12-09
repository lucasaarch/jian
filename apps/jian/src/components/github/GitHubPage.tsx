import { Menu } from '@base-ui/react/menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { keys, messageOf } from '../../hooks/threadKeys';
import { getPluginPage, runPluginAction } from '../../platform/pluginsApi';
import { Button } from '../Button';
import { Markdown } from '../chat/Markdown';
import { popupOption, popupSurface } from '../popup';
import { Segmented } from '../Segmented';
import { ToolbarItem } from '../shell/slots';

type PullRequestDetail = {
  number: number;
  title: string;
  repository: string;
  author: string;
  avatarUrl?: string;
  state: string;
  draft: boolean;
  merged: boolean;
  body?: string | null;
  createdAt: string;
  updatedAt: string;
  head: { ref: string };
  base: { ref: string };
  additions: number;
  deletions: number;
  changedFiles: number;
  reviewers: { login: string; avatar_url?: string }[];
  labels: { name: string; color: string }[];
  activity?: {
    id: string;
    kind: 'opened' | 'comment' | 'commits';
    author: string;
    avatarUrl?: string;
    createdAt: string;
    body?: string;
    count?: number;
  }[];
};

export type PullRequestTab = 'summary' | 'changes';

/** A pull request detail within Jian, loaded through the connected GitHub installation. */
export function GitHubPage({
  gatewayUrl,
  pull,
  onBack,
}: {
  gatewayUrl: string;
  pull: { repository: string; number: number } | null;
  onBack: () => void;
}) {
  const [tab, setTab] = useState<PullRequestTab>('summary');
  const request = useQuery({
    queryKey: [...keys.plugins(gatewayUrl), 'page', 'github', 'pull-request', pull],
    queryFn: () =>
      getPluginPage(gatewayUrl, 'github', 'pull-requests', {
        pull: `${pull?.repository}/${pull?.number}`,
      }),
    enabled: pull !== null,
  });
  const account = request.data?.accounts.find((one) => one.data?.pull);
  const detail = account?.data?.pull as PullRequestDetail | undefined;

  if (!pull) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center p-6 text-sm text-muted">
        Select a pull request to see its details.
      </div>
    );
  }
  if (request.isPending) {
    return <div className="flex-1 p-8 text-sm text-muted">Loading pull request…</div>;
  }
  if (!detail) {
    return (
      <div className="grid min-h-0 flex-1 content-center justify-items-center gap-3 p-8 text-center">
        <p className="text-sm text-muted">
          {request.isError
            ? 'Could not load this pull request. Check the GitHub connection and try again.'
            : 'This pull request is not available to the connected GitHub installations.'}
        </p>
        <Button type="button" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          Back to pull requests
        </Button>
      </div>
    );
  }

  const status = detail.merged
    ? { label: 'Merged', Icon: GitMerge, color: 'text-violet-500 dark:text-violet-400' }
    : detail.state === 'closed'
      ? { label: 'Closed', Icon: GitPullRequestClosed, color: 'text-bad' }
      : detail.draft
        ? { label: 'Draft', Icon: GitPullRequestDraft, color: 'text-muted' }
        : { label: 'Open', Icon: GitPullRequest, color: 'text-good' };
  const StatusIcon = status.Icon;

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <ToolbarItem placement="start">
        <GitHubTabs
          tab={tab}
          onChange={setTab}
          additions={detail.additions}
          deletions={detail.deletions}
        />
      </ToolbarItem>
      {tab === 'summary' ? (
        <div className="under-toolbar grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_minmax(220px,300px)]">
          <main className="min-w-0 px-6 py-7 md:px-10 lg:px-12">
            <div className="mx-auto max-w-4xl">
              <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-muted">
                <PullRequestStatus
                  gatewayUrl={gatewayUrl}
                  accountId={account?.id}
                  pull={detail}
                  label={status.label}
                  Icon={StatusIcon}
                  color={status.color}
                />
                <span>
                  {detail.repository} #{detail.number}
                </span>
              </div>
              <h1 className="mb-4 text-3xl font-semibold tracking-tight text-ink">
                {detail.title}
              </h1>
              <div className="mb-10 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 text-sm text-muted">
                {detail.avatarUrl ? (
                  <img src={detail.avatarUrl} alt="" className="size-7 rounded-full object-cover" />
                ) : null}
                <span className="font-medium text-ink">{detail.author}</span>
                <span>opened {relativeTime(detail.createdAt)}</span>
                <span aria-hidden="true">·</span>
                <span className="max-w-48 truncate" title={detail.head.ref}>
                  {detail.head.ref}
                </span>
                <span aria-hidden="true">→</span>
                <span className="max-w-48 truncate" title={detail.base.ref}>
                  {detail.base.ref}
                </span>
              </div>
              <article className="min-w-0">
                {detail.body ? (
                  <Markdown text={detail.body} />
                ) : (
                  <p className="text-sm text-muted">No description provided.</p>
                )}
              </article>
            </div>
          </main>
          <aside className="px-6 py-6">
            <div className="grid gap-6 text-sm">
              <DetailSection title="Reviewers">
                {detail.reviewers.length ? (
                  detail.reviewers.map((reviewer) => (
                    <div key={reviewer.login} className="flex items-center gap-2 text-muted">
                      {reviewer.avatar_url ? (
                        <img src={reviewer.avatar_url} alt="" className="size-6 rounded-full" />
                      ) : null}
                      {reviewer.login}
                    </div>
                  ))
                ) : (
                  <p className="text-muted">No reviewers</p>
                )}
              </DetailSection>
              <DetailSection title="Checks">
                <p className="text-muted">Checks are not available yet</p>
              </DetailSection>
              <DetailSection title="Labels">
                {detail.labels.length ? (
                  <div className="flex flex-wrap gap-2">
                    {detail.labels.map((label) => (
                      <span
                        key={label.name}
                        className="rounded-full border border-glass-edge px-2.5 py-1 text-xs text-ink"
                        style={{ borderColor: `#${label.color}66` }}
                      >
                        {label.name}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted">No labels</p>
                )}
              </DetailSection>
              <DetailSection title="Changes">
                <p className="text-muted">
                  <span className="text-good">+{detail.additions}</span>{' '}
                  <span className="text-bad">−{detail.deletions}</span>
                  <span> · {detail.changedFiles} files</span>
                </p>
              </DetailSection>
            </div>
          </aside>
          <ActivitySection activity={detail.activity ?? []} />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center p-8 text-center">
          <div className="grid justify-items-center gap-2">
            <p className="font-medium text-ink">File changes</p>
            <p className="max-w-sm text-sm text-muted">
              The summary is ready. The file-by-file diff will be added next.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

/** Compact summary and diff tabs placed in the content column's toolbar. */
export function GitHubTabs({
  tab,
  onChange,
  additions,
  deletions,
}: {
  tab: PullRequestTab;
  onChange: (tab: PullRequestTab) => void;
  additions: number;
  deletions: number;
}) {
  return (
    <Segmented
      label="Pull request view"
      value={tab}
      flat
      onChange={(next) => onChange(next as PullRequestTab)}
      options={[
        { value: 'summary', label: 'Summary' },
        {
          value: 'changes',
          label: 'Changes',
          count: (
            <span className="inline-flex gap-1">
              <span className="text-good">+{additions}</span>
              <span className="text-bad">−{deletions}</span>
            </span>
          ),
        },
      ]}
    />
  );
}

function PullRequestStatus({
  gatewayUrl,
  accountId,
  pull,
  label,
  Icon,
  color,
}: {
  gatewayUrl: string;
  accountId?: string;
  pull: PullRequestDetail;
  label: string;
  Icon: typeof GitPullRequest;
  color: string;
}) {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (status: 'draft' | 'open' | 'closed') => {
      if (!accountId)
        throw new Error('No connected GitHub installation can update this pull request.');
      return runPluginAction(gatewayUrl, 'github', 'set_pull_status', {
        accountId,
        item: { kind: 'pull_request', id: `${pull.repository.toLowerCase()}#${pull.number}` },
        agentId: null,
        params: { status },
      });
    },
    onSuccess: async () => {
      toast.success('Pull request status updated.');
      await client.invalidateQueries({
        queryKey: [...keys.plugins(gatewayUrl), 'page', 'github'],
      });
    },
    onError: (error) => toast.error(messageOf(error)),
  });
  const immutable = pull.merged || pull.state === 'merged';
  const current = immutable
    ? 'merged'
    : pull.state === 'closed'
      ? 'closed'
      : pull.draft
        ? 'draft'
        : 'open';
  const options = [
    {
      id: 'draft',
      label: 'Draft',
      Icon: GitPullRequestDraft,
      color: 'text-muted',
      disabled: immutable || pull.state === 'closed',
    },
    { id: 'open', label: 'Open', Icon: GitPullRequest, color: 'text-good', disabled: immutable },
    {
      id: 'closed',
      label: 'Closed',
      Icon: GitPullRequestClosed,
      color: 'text-bad',
      disabled: immutable,
    },
  ] as const;

  return (
    <Menu.Root>
      <Menu.Trigger
        disabled={immutable || mutation.isPending}
        className={`inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-sm font-medium outline-none transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default disabled:opacity-100 ${statusSurface(current)} ${color}`}
      >
        <Icon size={16} aria-hidden="true" />
        {mutation.isPending ? 'Updating…' : label}
        {immutable ? null : <ChevronDown size={14} aria-hidden="true" />}
      </Menu.Trigger>
      {immutable ? null : (
        <Menu.Portal>
          <Menu.Positioner side="bottom" align="start" sideOffset={6} className="z-50">
            <Menu.Popup className={`${popupSurface} min-w-44 p-1.5`}>
              {options.map(
                ({ id, label: optionLabel, Icon: OptionIcon, color: optionColor, disabled }) => (
                  <Menu.Item
                    key={id}
                    disabled={disabled || mutation.isPending || current === id}
                    onClick={() => mutation.mutate(id)}
                    className={popupOption}
                  >
                    <OptionIcon size={15} aria-hidden="true" className={optionColor} />
                    {optionLabel}
                    {current === id ? (
                      <Check size={15} aria-hidden="true" className="ml-auto" />
                    ) : null}
                  </Menu.Item>
                ),
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      )}
    </Menu.Root>
  );
}

function ActivitySection({ activity }: { activity: NonNullable<PullRequestDetail['activity']> }) {
  return (
    <section className="col-span-full border-t border-glass-edge px-6 py-8 md:px-10 lg:px-12">
      <div className="mx-auto grid max-w-6xl gap-5">
        <h2 className="text-xl font-semibold text-ink">Activity</h2>
        {activity.length ? (
          <div className="grid gap-3">
            {activity.map((entry) => (
              <ActivityEntry key={entry.id} entry={entry} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">Pull request activity will appear here.</p>
        )}
      </div>
    </section>
  );
}

function ActivityEntry({ entry }: { entry: NonNullable<PullRequestDetail['activity']>[number] }) {
  const Icon = entry.kind === 'commits' ? GitCommitHorizontal : GitPullRequest;
  const label =
    entry.kind === 'opened'
      ? 'opened this pull request'
      : entry.kind === 'commits'
        ? `${entry.count ?? 0} commits`
        : 'commented';

  return (
    <article className="rounded-2xl border border-glass-edge p-4 md:px-5">
      <div className="flex min-w-0 items-center gap-2 text-sm text-muted">
        {entry.kind === 'commits' ? (
          <Icon size={17} aria-hidden="true" className="shrink-0" />
        ) : entry.avatarUrl ? (
          <img src={entry.avatarUrl} alt="" className="size-6 shrink-0 rounded-full object-cover" />
        ) : (
          <Icon
            size={17}
            aria-hidden="true"
            className={`shrink-0 ${entry.kind === 'opened' ? 'text-good' : ''}`}
          />
        )}
        <span className="truncate font-medium text-ink">{entry.author}</span>
        <span>{label}</span>
        <time className="ml-auto shrink-0" dateTime={entry.createdAt}>
          {relativeTime(entry.createdAt)}
        </time>
      </div>
      {entry.body ? (
        <div className="mt-4 border-t border-glass-edge pt-4">
          <Markdown text={entry.body} />
        </div>
      ) : null}
    </article>
  );
}

function statusSurface(status: string) {
  if (status === 'merged') return 'bg-violet-500/15';
  if (status === 'closed') return 'bg-bad/15';
  if (status === 'draft') return 'bg-glass-hover';
  return 'bg-good/15';
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3">
      <h2 className="text-sm font-medium text-ink">{title}</h2>
      {children}
    </section>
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
