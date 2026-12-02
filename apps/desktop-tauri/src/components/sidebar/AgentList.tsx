import type { AgentSummary, ThreadSummary } from '@jian/protocol';
import { LoaderCircle, Settings2, TriangleAlert } from 'lucide-react';
import { useActivity, useHomes } from '../../hooks/useThreads';
import { type Activity, latestRun, runsOf, type Work, worksOf } from '../../lib/activity';
import { isTalking, useChatStore } from '../../stores/chatStore';
import { isUnread, useSeenStore } from '../../stores/seenStore';
import { AgentFace } from '../AgentFace';
import type { Mood } from '../bot/botLife';
import { GroupList } from './GroupList';
import { SectionHeading } from './SectionHeading';

const NOTHING: Activity = { threads: [], runs: [] };
const row =
  'flex w-full min-w-0 items-center rounded-xl text-left text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink';

/** Every agent, alive: what its bot does is what the agent does. */
export function AgentList({
  gatewayUrl,
  agents,
  selectedId,
  openThreadId,
  configuring,
  openGroupId,
  onSelect,
  onConfigure,
  onCreate,
  onOpenGroup,
  onGroupClosed,
}: {
  gatewayUrl: string;
  agents: AgentSummary[];
  selectedId: string | undefined;
  /** The conversation that is open, when it is not the agent's home. */
  openThreadId: string | undefined;
  /** What is open is how the selected agent is set up. */
  configuring: boolean;
  /** The group that is open, in the chat's place. */
  openGroupId: string | undefined;
  onSelect: (agentId: string, threadId?: string) => void;
  onConfigure: (agentId: string) => void;
  onCreate: () => void;
  onOpenGroup: (groupId: string) => void;
  /** The open group was deleted. */
  onGroupClosed: () => void;
}) {
  const activity = useActivity(gatewayUrl) ?? NOTHING;
  const homes = useHomes(
    gatewayUrl,
    agents.map(({ id }) => id),
  );

  return (
    <nav
      aria-label="Agents"
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-1 overflow-y-auto overscroll-none px-2 pb-2 select-none [--under-toolbar:0.5rem]"
    >
      <SectionHeading action="New agent" onAction={onCreate}>
        Agents
      </SectionHeading>
      {agents.map((agent) => (
        <AgentEntry
          key={agent.id}
          agent={agent}
          activity={activity}
          home={homes.get(agent.id)}
          selected={agent.id === selectedId}
          openThreadId={openThreadId}
          configuring={configuring}
          onSelect={onSelect}
          onConfigure={onConfigure}
        />
      ))}
      <GroupList
        gatewayUrl={gatewayUrl}
        agents={agents}
        activity={activity}
        openId={openGroupId}
        onOpen={onOpenGroup}
        onClosed={onGroupClosed}
      />
    </nav>
  );
}

function AgentEntry({
  agent,
  activity,
  home,
  selected,
  openThreadId,
  configuring,
  onSelect,
  onConfigure,
}: {
  agent: AgentSummary;
  activity: Activity;
  home: ThreadSummary | undefined;
  selected: boolean;
  openThreadId: string | undefined;
  configuring: boolean;
  onSelect: (agentId: string, threadId?: string) => void;
  onConfigure: (agentId: string) => void;
}) {
  const since = useSeenStore((store) => store.since);
  const seen = useSeenStore((store) => store.seen);
  const going = runsOf(activity, agent.id);
  const talking = useChatStore(({ speech }) =>
    going.some(({ threadId }) => isTalking(speech[threadId])),
  );
  const task = useChatStore(({ tasks }) =>
    going.map(({ threadId }) => tasks[threadId]).find((text) => text !== undefined),
  );
  const unread = (thread: ThreadSummary) => isUnread({ since, seen }, thread);
  // As it is now: the home that was read is as it was then.
  const homeNow = activity.threads.find(({ id }) => id === home?.id) ?? home;
  // Until the home is known, it could be taken for something apart from it.
  const works = home ? worksOf(activity, agent.id, home.id, openThreadId, unread) : [];
  const configured = selected && configuring;
  const atHome = selected && !openThreadId && !configuring;
  const news = !atHome && homeNow !== undefined && unread(homeNow);
  const failed = latestRun(activity, agent.id, home?.id)?.state === 'failed';
  // Only the one sat at the composer moves its mouth.
  const mood: Mood = going.length > 0 ? 'thinking' : failed ? 'down' : 'idle';
  const doing = talking
    ? 'Writing…'
    : going.length === 0
      ? ''
      : going.every(({ state }) => state === 'waiting')
        ? 'Waiting for its subagents…'
        : task
          ? `${task}…`
          : 'Working…';

  return (
    <div className="grid min-w-0 grid-cols-1 gap-0.5">
      {/* The row is what is pointed at, and not one of the two buttons in it. */}
      <div
        className={`group/agent relative rounded-xl transition-colors hover:bg-glass-hover has-aria-[current=page]:bg-glass-press`}
      >
        <button
          type="button"
          aria-current={atHome ? 'page' : undefined}
          onClick={() => onSelect(agent.id)}
          // Room for what it is doing, so the list does not move each time one starts.
          className={`flex min-h-12 w-full min-w-0 items-center gap-2.5 rounded-xl px-2 text-left text-sm transition-colors group-hover/agent:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${selected && !openThreadId ? 'text-ink' : 'text-muted'}`}
        >
          <AgentFace agent={agent} mood={mood} className="size-7 text-xs" />
          <span
            className={`grid min-w-0 flex-1 grid-cols-1 ${agent.canManage ? 'group-focus-within/agent:pr-8 group-hover/agent:pr-8 pointer-coarse:pr-8' : ''}`}
          >
            <span className={`truncate ${news ? 'font-medium text-ink' : ''}`}>{agent.name}</span>
            {doing ? <span className="truncate text-xs text-muted">{doing}</span> : null}
          </span>
          {news ? (
            <span
              className={
                agent.canManage
                  ? 'group-focus-within/agent:hidden group-hover/agent:hidden pointer-coarse:mr-8'
                  : ''
              }
            >
              <Unread />
            </span>
          ) : null}
        </button>
        {agent.canManage ? (
          <button
            type="button"
            aria-label={`Settings of ${agent.name}`}
            title="Settings"
            aria-current={configured ? 'page' : undefined}
            onClick={() => onConfigure(agent.id)}
            className="absolute top-1/2 right-2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted opacity-0 transition-[opacity,background-color,color] group-focus-within/agent:opacity-100 group-hover/agent:opacity-100 hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent aria-[current=page]:text-ink aria-[current=page]:opacity-100 pointer-coarse:opacity-100"
          >
            <Settings2 size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {works.length > 0 ? (
        <ul aria-label={`What ${agent.name} works on`} className="grid grid-cols-1 gap-0.5 pl-9">
          {works.map((work) => (
            <li key={work.thread.id} className="min-w-0">
              <WorkEntry
                work={work}
                open={selected && work.thread.id === openThreadId}
                onOpen={() => onSelect(agent.id, work.thread.id)}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function WorkEntry({ work, open, onOpen }: { work: Work; open: boolean; onOpen: () => void }) {
  const { thread, state, unread } = work;
  const news = unread && !open;
  return (
    <button
      type="button"
      aria-current={open ? 'page' : undefined}
      onClick={onOpen}
      className={`${row} gap-2 px-2 py-1.5 text-[13px]`}
    >
      <span className={`min-w-0 flex-1 truncate ${news ? 'text-ink' : ''}`}>
        {thread.title || 'Untitled'}
      </span>
      {state === 'working' ? (
        <>
          <LoaderCircle
            size={13}
            aria-hidden="true"
            className="shrink-0 animate-spin motion-reduce:animate-none"
          />
          <span className="sr-only">working</span>
        </>
      ) : state === 'failed' ? (
        <>
          <TriangleAlert size={13} aria-hidden="true" className="shrink-0 text-bad" />
          <span className="sr-only">failed</span>
        </>
      ) : news ? (
        <Unread />
      ) : null}
    </button>
  );
}

const Unread = () => (
  <>
    <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" />
    <span className="sr-only">unread</span>
  </>
);
