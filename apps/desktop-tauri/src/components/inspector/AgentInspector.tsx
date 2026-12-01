import type { AgentSummary } from '@jian/protocol';
import { useChannels, useContextFill, useObjective } from '../../hooks/useInspector';
import { useSchedules } from '../../hooks/useSchedules';
import { useActivity, useCompact, useHome, useSubagents } from '../../hooks/useThreads';
import { runsOf, workThreadsOf } from '../../lib/activity';
import { useChatStore } from '../../stores/chatStore';
import { useShellStore } from '../../stores/shellStore';
import { AgentFace } from '../AgentFace';
import { RoleBadge } from '../RoleBadge';
import { Segmented } from '../Segmented';
import { ToolbarItem } from '../shell/slots';
import { ContextMeter } from './ContextMeter';
import { ChannelList, ScheduleList, SubagentList, WorkList } from './lists';
import { Objective } from './Objective';
import { Nothing, Section } from './Section';

const tabs = [
  { value: 'now', label: 'Conversation' },
  { value: 'about', label: 'Agent' },
] as const;

interface About {
  gatewayUrl: string;
  agent: AgentSummary;
  onOpenThread: (threadId: string) => void;
  /** Leads to the agent's schedules, for who may change them. */
  onManageSchedules?: () => void;
}

/** All there is to know of the conversation in front of the person, and of who it is with. */
export function AgentInspector({ threadId, ...about }: About & { threadId?: string }) {
  const tab = useShellStore((store) => store.inspectorTab);
  const set = useShellStore((store) => store.set);
  const { gatewayUrl, agent } = about;
  const home = useHome(gatewayUrl, agent.id);
  const shown = threadId ?? home.data?.id;

  return (
    <>
      <ToolbarItem placement="start">
        <Segmented
          flat
          label="Details"
          value={tab}
          options={[...tabs]}
          onChange={(inspectorTab) => set({ inspectorTab })}
        />
      </ToolbarItem>
      <div className="under-toolbar grid flex-1 grid-cols-1 content-start gap-7 overflow-y-auto overscroll-none px-4 pb-8 [--under-toolbar:0.5rem]">
        {tab === 'about' ? (
          <AgentFacts {...about} homeId={home.data?.id} />
        ) : shown ? (
          <ConversationFacts key={shown} {...about} threadId={shown} />
        ) : null}
      </div>
    </>
  );
}

function ConversationFacts({
  gatewayUrl,
  agent,
  threadId,
  onOpenThread,
}: About & { threadId: string }) {
  const { data: context, isError } = useContextFill(gatewayUrl, threadId, agent.id);
  const { objective, set, drop } = useObjective(gatewayUrl, threadId, agent.id);
  const compact = useCompact(gatewayUrl, threadId, agent.id);
  const summarizing = useChatStore(({ doing }) => doing[threadId] === 'summarizing');
  const subagents = useSubagents(gatewayUrl, threadId);
  const activity = useActivity(gatewayUrl);
  const working =
    activity !== undefined && runsOf(activity, agent.id).some((run) => run.threadId === threadId);

  return (
    <>
      {context ? (
        <ContextMeter
          context={context}
          working={working || summarizing || compact.isPending}
          onSummarize={() => compact.mutate()}
        />
      ) : isError ? (
        <Section title="Context">
          <Nothing>It could not be read.</Nothing>
        </Section>
      ) : null}
      {objective !== undefined ? (
        <Objective objective={objective} onSet={set} onDrop={drop} />
      ) : null}
      <SubagentList subagents={subagents ?? []} onOpen={onOpenThread} />
    </>
  );
}

function AgentFacts({
  gatewayUrl,
  agent,
  homeId,
  onOpenThread,
  onManageSchedules,
}: About & { homeId: string | undefined }) {
  const schedules = useSchedules(gatewayUrl, agent.id);
  const channels = useChannels(gatewayUrl, agent.id);
  const activity = useActivity(gatewayUrl);
  const works = activity && homeId ? workThreadsOf(activity, agent.id, homeId) : [];

  return (
    <>
      <div className="flex min-w-0 items-center gap-3">
        <AgentFace agent={agent} className="size-12 text-lg font-semibold" />
        <div className="grid min-w-0 grid-cols-1">
          <p className="truncate font-medium">{agent.name}</p>
        </div>
        <RoleBadge role={agent.role} />
      </div>
      <Section title="Description">
        {agent.description ? (
          <p className="text-sm leading-relaxed wrap-anywhere">{agent.description}</p>
        ) : (
          <Nothing>None yet.</Nothing>
        )}
      </Section>
      {agent.instructions ? (
        <Section title="Instructions">
          <p className="text-sm leading-relaxed whitespace-pre-line wrap-anywhere">
            {agent.instructions}
          </p>
        </Section>
      ) : null}
      {schedules.data ? (
        <ScheduleList schedules={schedules.data} onManage={onManageSchedules} />
      ) : null}
      {channels.data ? <ChannelList channels={channels.data} /> : null}
      <WorkList threads={works} onOpen={onOpenThread} />
    </>
  );
}
