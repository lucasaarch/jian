import type { ChannelAccountView, ScheduleView, SubagentView, ThreadSummary } from '@jian/protocol';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { sentence, when } from '../../lib/format';
import { nextOf } from '../../lib/schedules';
import { Nothing, quiet, Section } from './Section';

const states: Record<SubagentView['state'], string> = {
  running: 'Working…',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

const channelStates: Record<string, string> = {
  connected: 'Connected',
  pairing: 'Waiting to be paired',
  needs_pairing: 'Not paired',
  disconnected: 'Off',
  logged_out: 'Signed out',
};

const channelNames: Record<string, string> = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  discord: 'Discord',
  slack: 'Slack',
  teams: 'Teams',
};

function Row({
  title,
  note,
  bad = false,
  onOpen,
}: {
  title: ReactNode;
  note: ReactNode;
  bad?: boolean;
  onOpen?: () => void;
}) {
  const text = (
    <span className="grid min-w-0 flex-1 grid-cols-1">
      <span className="truncate text-sm">{title}</span>
      <span className={`truncate text-xs ${bad ? 'text-bad' : 'text-muted'}`}>{note}</span>
    </span>
  );
  return (
    <li className="min-w-0">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="group -mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          {text}
          <ChevronRight
            size={14}
            aria-hidden="true"
            className="shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          />
        </button>
      ) : (
        <div className="flex min-w-0 py-1.5">{text}</div>
      )}
    </li>
  );
}

const List = ({ children }: { children: ReactNode }) => (
  <ul className="grid min-w-0 grid-cols-1">{children}</ul>
);

/** The agent's own helpers in this conversation. */
export function SubagentList({
  subagents,
  onOpen,
}: {
  subagents: SubagentView[];
  onOpen: (threadId: string) => void;
}) {
  return subagents.length > 0 ? (
    <Section title="Subagents">
      <List>
        {subagents.map(({ threadId, brief, state }) => (
          <Row
            key={threadId}
            title={brief.trim().split('\n')[0]}
            note={states[state]}
            bad={state === 'failed'}
            onOpen={() => onOpen(threadId)}
          />
        ))}
      </List>
    </Section>
  ) : null;
}

/** Everything it worked on apart from its home, the newest first. */
export function WorkList({
  threads,
  onOpen,
}: {
  threads: ThreadSummary[];
  onOpen: (threadId: string) => void;
}) {
  return threads.length > 0 ? (
    <Section title="Other conversations">
      <List>
        {threads.map(({ id, title, lastMessageAt, createdAt }) => (
          <Row
            key={id}
            title={title || 'Untitled'}
            note={when(lastMessageAt ?? createdAt)}
            onOpen={() => onOpen(id)}
          />
        ))}
      </List>
    </Section>
  ) : null;
}

/** What it does by itself, and when next. */
export function ScheduleList({
  schedules,
  onManage,
}: {
  schedules: ScheduleView[];
  /** Leads to where they are made, for who may. */
  onManage?: () => void;
}) {
  return (
    <Section
      title="Schedules"
      action={
        onManage ? (
          <button type="button" aria-label="Manage schedules" onClick={onManage} className={quiet}>
            Manage
          </button>
        ) : undefined
      }
    >
      {schedules.length === 0 ? <Nothing>Nothing is scheduled.</Nothing> : null}
      <List>
        {schedules.map((schedule) => (
          <Row
            key={schedule.id}
            title={schedule.name}
            bad={schedule.lastError !== null}
            note={schedule.lastError ? sentence(schedule.lastError) : nextOf(schedule)}
          />
        ))}
      </List>
    </Section>
  );
}

/** Where else it can be written to. */
export function ChannelList({ channels }: { channels: ChannelAccountView[] }) {
  return (
    <Section title="Channels">
      {channels.length === 0 ? <Nothing>None. It is only here.</Nothing> : null}
      <List>
        {channels.map(({ id, provider, status, providerAddress }) => (
          <Row
            key={id}
            title={channelNames[provider] ?? provider}
            bad={status === 'logged_out'}
            note={[channelStates[status] ?? status, providerAddress].filter(Boolean).join(', ')}
          />
        ))}
      </List>
    </Section>
  );
}
