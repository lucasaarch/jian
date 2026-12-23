'use client';

import { useScheduleList } from '../components/schedules/list';
import { Breadcrumbs } from '../kit';
import { type AgentItemPage, agentItemsPath, agentPath, agentSkillAt } from '../lib/navigation';
import { useAgent, useChannels } from '../lib/query/agent';
import { useActions } from '../lib/workspace';
import { usePathname, useSearchParams } from '../platform/navigation';
import { channelLabel } from './customize/channel-title';

const titles: Record<AgentItemPage, string> = {
  defaults: 'Defaults',
  schedules: 'Schedules',
  skills: 'Skills',
  memories: 'Memories',
  learning: 'Learning',
  channels: 'Channels',
  contacts: 'Contacts',
};

function ScheduleTrail({ id }: { id: string }) {
  const agent = useAgent();
  const { api } = useActions();
  const { list } = useScheduleList(api, agent.id);
  return (
    <Trail
      page="schedules"
      detail={id === 'new' ? 'New schedule' : list?.find((item) => item.id === id)?.name}
    />
  );
}

function ChannelTrail({ id }: { id: string }) {
  const channel = useChannels().find((item) => item.id === id && !item.revokedAt);
  return <Trail page="channels" detail={channel && channelLabel(channel.type)} />;
}

function Trail({ page, detail }: { page: AgentItemPage; detail: string | undefined }) {
  const { id, name } = useAgent();
  const parents = [{ label: name, href: agentPath(id, 'sessions') }];
  if (detail) parents.push({ label: titles[page], href: agentItemsPath(id, page) });
  return <Breadcrumbs parents={parents} current={detail || titles[page]} />;
}

export function AgentBreadcrumbs({ page }: { page: AgentItemPage }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const channel = params.get('channel');
  const schedule = params.get('schedule');
  if (page === 'schedules' && schedule) return <ScheduleTrail id={schedule} />;
  if (page === 'channels' && channel) return <ChannelTrail id={channel} />;
  return <Trail page={page} detail={agentSkillAt(pathname)} />;
}

export function AgentItemBar({ page }: { page: AgentItemPage }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-20 select-none">
      {page !== 'learning' && (
        <div className="conversation-glass-top" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
      )}
      <div className="relative z-[2] flex h-(--chrome-top) items-center pl-52 over-sidebar:pl-5 pr-[calc(var(--window-controls,0px)+1.25rem)]">
        <AgentBreadcrumbs page={page} />
      </div>
    </div>
  );
}
