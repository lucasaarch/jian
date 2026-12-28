'use client';

import { Menu } from '@base-ui/react/menu';
import { GATEWAY_SESSION_CHANNEL } from '@jian/contracts';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { ChevronRight, Ellipsis, Plus } from 'lucide-react';
import { AnimatePresence, motion, useInView, useIsPresent, useReducedMotion } from 'motion/react';
import { type ReactNode, useId, useMemo, useRef } from 'react';
import { agentActivity } from '../components/sessions/activity-labels';
import { WhatsAppLogo } from '../components/ui';
import { AgentFace, iconButton, type Renaming, searchableMenuPopup } from '../kit';
import { ShinyText } from '../kit/shiny-text';
import {
  type Contact,
  type GatewayApi,
  gatewayApi,
  type Profile,
  type Run,
  type Session,
} from '../lib/api';
import { conversationName, renamedContact } from '../lib/conversation-name';
import type { AgentItemPage } from '../lib/navigation';
import { type AgentMaintenance, useAgentOverlay } from '../lib/stores/agent-overlay';
import { useLayout } from '../lib/stores/layout';
import { unread } from '../lib/unread';
import { notifyError } from '../lib/workspace';
import type { GatewayConnection } from '../platform/gateway';
import { AgentActionEntries, AgentEditMenu } from './agent-edit-menu';
import { ChatRow } from './chat-row';
import { lastAt } from './chat-sections';

export type ThreadGateway = {
  id: string;
  name: string;
  connection: GatewayConnection;
  available: boolean;
  status: string;
};

export type GatewayThreadTarget =
  | { gatewayId: string; page: 'global'; path: string }
  | {
      gatewayId: string;
      profileId: string;
      sessionId?: string;
      page?: 'agent' | 'settings' | AgentMaintenance | AgentItemPage;
    }
  | { gatewayId: string; page: 'create' };

type GatewayThreadsProps = {
  gateways: ThreadGateway[];
  activeGatewayId: string;
  activeProfileId?: string | undefined;
  activeThreads?: ReactNode;
  activeProfiles?: Profile[] | undefined;
  open: (target: GatewayThreadTarget) => void;
};

// A gateway switch remounts the panel. Its index stays available and IDs from different gateways
// never share entries. The active panel's global offline state must not suspend other gateways.
const index = new QueryClient({
  defaultOptions: { queries: { networkMode: 'always', staleTime: 15_000, retry: false } },
});

const groupKey = (gatewayId: string, profileId?: string) => JSON.stringify([gatewayId, profileId]);

function useDisclosure(key: string, initiallyOpen: boolean) {
  const saved = useLayout((state) => state.agentGroups[key]);
  const setExpanded = useLayout((state) => state.setAgentGroupExpanded);
  const opened = saved ?? initiallyOpen;
  return [opened, () => setExpanded(key, !opened)] as const;
}

const row =
  'flex min-w-0 items-center gap-2 rounded-md text-left text-[13px] text-muted transition-colors hover:text-ink aria-[current=page]:font-medium aria-[current=page]:text-ink';

const hoverActions =
  'flex items-center gap-1 opacity-0 transition-opacity group-hover/agent:opacity-100 group-focus-within/agent:opacity-100 pointer-coarse:opacity-100';

function Disclosure({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return (
    <div id={id} className="min-w-0">
      <AnimatePresence initial={false}>
        {open && <DisclosureBody key="body">{children}</DisclosureBody>}
      </AnimatePresence>
    </div>
  );
}

function DisclosureBody({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotion();
  return (
    <motion.div
      className="grid min-w-0"
      initial={{ gridTemplateRows: '0fr', opacity: 0 }}
      animate={{ gridTemplateRows: '1fr', opacity: 1 }}
      exit={{ gridTemplateRows: '0fr', opacity: 0 }}
      transition={{ duration: still ? 0 : 0.22, ease: [0.22, 1, 0.36, 1] }}
      inert={!present}
      aria-hidden={!present || undefined}
    >
      <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
    </motion.div>
  );
}

export function GatewayThreads(props: GatewayThreadsProps) {
  return (
    <section
      aria-label="Agents"
      className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 pb-4"
    >
      <div className="grid min-w-0 gap-2">
        {props.gateways.map((gateway) => (
          <GatewayGroup key={gateway.id} gateway={gateway} {...props} />
        ))}
      </div>
    </section>
  );
}

function GatewayGroup({
  gateway,
  activeGatewayId,
  activeProfileId,
  activeThreads,
  activeProfiles,
  open,
}: GatewayThreadsProps & { gateway: ThreadGateway }) {
  const [expanded, toggle] = useDisclosure(groupKey(gateway.id), true);
  const api = useMemo(() => gatewayApi(gateway.connection), [gateway.connection]);
  const indexed = useQuery(
    {
      queryKey: ['profiles', gateway.id],
      queryFn: () => api.profiles(),
      enabled: gateway.available && expanded && !(gateway.id === activeGatewayId && activeProfiles),
      refetchInterval: 20_000,
    },
    index,
  );
  const profiles = (gateway.id === activeGatewayId ? activeProfiles : undefined) ?? indexed.data;
  const contentId = useId();
  return (
    <section aria-label={gateway.name} className="grid min-w-0 content-start gap-px">
      <div className="flex min-h-8 min-w-0 items-center gap-1 pl-2.5 pr-0.5">
        <button
          type="button"
          className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          onClick={toggle}
          aria-expanded={expanded}
          aria-controls={contentId}
          title={gateway.status}
        >
          <span className="min-w-0 truncate">{gateway.name}</span>
          <span
            role="img"
            aria-label={gateway.status}
            className={`size-1.5 shrink-0 rounded-full ${gateway.available ? 'bg-good' : 'bg-muted'}`}
          />
        </button>
        <button
          type="button"
          className={iconButton}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${gateway.name}`}
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={toggle}
        >
          <ChevronRight
            size={14}
            aria-hidden="true"
            className={`motion-safe:transition-transform ${expanded ? 'rotate-90' : ''}`}
          />
        </button>
        <button
          type="button"
          className={iconButton}
          aria-label={`New agent on ${gateway.name}`}
          disabled={!gateway.available}
          onClick={() => open({ gatewayId: gateway.id, page: 'create' })}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>
      <Disclosure id={contentId} open={expanded}>
        <div className="grid min-w-0 gap-px">
          {profiles?.map((agent) => (
            <AgentGroup
              key={agent.id}
              agent={agent}
              api={api}
              gateway={gateway}
              selected={gateway.id === activeGatewayId && agent.id === activeProfileId}
              activeThreads={activeThreads}
              profiles={profiles}
              open={open}
            />
          ))}
          {!profiles?.length && (
            <p
              role={indexed.isPending && gateway.available ? 'status' : undefined}
              className="px-3 py-1 text-xs text-muted"
            >
              {indexed.isError
                ? 'Could not load agents.'
                : !gateway.available
                  ? 'No cached agents.'
                  : indexed.isPending
                    ? 'Loading agents…'
                    : 'No agents yet.'}
              {indexed.isError && gateway.available && (
                <button
                  type="button"
                  className="ml-2 underline"
                  onClick={() => void indexed.refetch()}
                >
                  Retry
                </button>
              )}
            </p>
          )}
        </div>
      </Disclosure>
    </section>
  );
}

function AgentGroup({
  agent,
  api,
  gateway,
  selected,
  activeThreads,
  profiles,
  open,
}: {
  agent: Profile;
  api: GatewayApi;
  gateway: ThreadGateway;
  selected: boolean;
  activeThreads: ReactNode;
  profiles: Profile[];
  open: GatewayThreadsProps['open'];
}) {
  const [expanded, toggle] = useDisclosure(groupKey(gateway.id, agent.id), selected);
  const target = { gatewayId: gateway.id, profileId: agent.id };
  const useActiveRows = selected && Boolean(activeThreads);
  const sessions = useQuery(
    {
      queryKey: ['sessions', gateway.id, agent.id],
      queryFn: () => api.sessions(agent.id),
      enabled: expanded && gateway.available && !useActiveRows,
      refetchInterval: 15_000,
    },
    index,
  );
  const contacts = useQuery(
    {
      queryKey: ['contacts', gateway.id, agent.id],
      queryFn: () => api.contacts(agent.id),
      enabled:
        expanded &&
        gateway.available &&
        !useActiveRows &&
        Boolean(sessions.data?.some((session) => session.channel === 'whatsapp')),
      refetchInterval: 15_000,
    },
    index,
  );
  const activity = useQuery(
    {
      queryKey: ['activities', gateway.id, agent.id],
      queryFn: () => api.activities(agent.id),
      enabled: (selected || expanded) && gateway.available,
      refetchInterval: 5_000,
    },
    index,
  );
  const runs = activity.data ?? [];
  const runningThreads = new Map(
    runs
      .filter((run) => !run.subagent && (run.status === 'queued' || run.status === 'running'))
      .map((run) => [run.sessionId, agentActivity(run)]),
  );
  const status =
    runningThreads.size > 1
      ? `${runningThreads.size} threads running`
      : runningThreads.values().next().value;
  const edit = () => {
    if (selected) useAgentOverlay.getState().openEditor(agent.id);
    else open({ ...target, page: 'settings' });
  };
  const maintain = (kind: AgentMaintenance) => {
    if (selected) useAgentOverlay.getState().confirmMaintenance(agent.id, kind);
    else open({ ...target, page: kind });
  };
  const openPage = (page: AgentItemPage) => open({ ...target, page });
  const threadListId = useId();
  return (
    <div data-selected={selected || undefined} className="group/agent grid min-w-0 rounded-lg">
      <div className="relative flex min-w-0 items-center">
        <AgentEditMenu
          onEdit={edit}
          onPage={openPage}
          onMaintenance={maintain}
          disabled={!gateway.available}
          trigger={
            <button
              type="button"
              className={`${row} min-h-8 w-full px-2 pr-9 focus-visible:bg-glass-hover group-hover/agent:pr-24 group-focus-within/agent:pr-24`}
              aria-current={selected ? 'page' : undefined}
              title={`${agent.name} · ${gateway.name}`}
              onClick={() => {
                if (!selected) {
                  if (!expanded) toggle();
                  open({ ...target, page: 'agent' });
                }
              }}
              onDoubleClick={selected ? toggle : undefined}
            >
              <SidebarAgentFace agent={agent} />
              <span className="grid min-w-0">
                <span className="truncate leading-4">{agent.name}</span>
                {status && (
                  <span className="truncate text-[10px] leading-3 text-muted" title={status}>
                    <ShinyText className="max-w-full truncate align-bottom">{status}</ShinyText>
                  </span>
                )}
              </span>
            </button>
          }
        />
        <div className="pointer-events-none absolute inset-y-0 right-0.5 flex items-center gap-1">
          <div className={hoverActions}>
            <Menu.Root>
              <Menu.Trigger
                aria-label={`Actions for ${agent.name}`}
                className={`${iconButton} pointer-events-auto`}
                disabled={!gateway.available}
              >
                <Ellipsis size={15} aria-hidden="true" />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner align="start" sideOffset={5} className="z-50">
                  <Menu.Popup className={searchableMenuPopup}>
                    <AgentActionEntries onEdit={edit} onMaintenance={maintain} onPage={openPage} />
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
            <button
              type="button"
              className={`${iconButton} pointer-events-auto`}
              aria-label={`New chat with ${agent.name}`}
              disabled={!gateway.available}
              onClick={() => open(target)}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className={`${iconButton} pointer-events-auto ${selected ? '' : 'opacity-0 group-hover/agent:opacity-100 group-focus-within/agent:opacity-100 pointer-coarse:opacity-100'}`}
            aria-expanded={expanded}
            aria-controls={threadListId}
            aria-label={`Threads for ${agent.name}`}
            onClick={toggle}
          >
            <ChevronRight
              size={14}
              aria-hidden="true"
              className={`motion-safe:transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
          </button>
        </div>
      </div>
      <Disclosure id={threadListId} open={expanded}>
        <div className="mt-2 grid min-w-0 gap-px px-1.5 pb-1.5">
          {useActiveRows ? (
            activeThreads
          ) : (
            <ThreadList
              api={api}
              gatewayId={gateway.id}
              profileId={agent.id}
              sessions={sessions.data}
              runs={runs}
              contacts={contacts.data ?? []}
              loading={sessions.isPending && gateway.available}
              failed={sessions.isError}
              profiles={profiles}
              open={(sessionId) => open({ ...target, sessionId })}
            />
          )}
        </div>
      </Disclosure>
    </div>
  );
}

function SidebarAgentFace({ agent }: { agent: Profile }) {
  const face = useRef<HTMLSpanElement>(null);
  const visible = useInView(face);

  return (
    <span ref={face} className="block shrink-0">
      <AgentFace name={agent.name} avatar={agent.avatar} size={1.75} live={visible} />
    </span>
  );
}

function ThreadList({
  api,
  gatewayId,
  profileId,
  sessions,
  runs,
  contacts,
  profiles,
  loading,
  failed,
  open,
}: {
  api: GatewayApi;
  gatewayId: string;
  profileId: string;
  sessions?: Session[] | undefined;
  runs: Run[];
  contacts: Contact[];
  profiles: Profile[];
  loading: boolean;
  failed: boolean;
  open: (id: string) => void;
}) {
  const sorted = sessions?.toSorted(
    (a, b) => Number(b.pinned) - Number(a.pinned) || lastAt(b).localeCompare(lastAt(a)),
  );
  if (!sorted?.length) {
    return (
      <p
        className="flex min-h-7 items-center px-2 text-xs text-muted"
        role={loading ? 'status' : undefined}
      >
        {failed ? 'Could not load chats.' : loading ? 'Loading chats…' : 'No chats yet.'}
      </p>
    );
  }

  const key = ['sessions', gatewayId, profileId];
  const save = async (write: () => Promise<unknown>, message: string) => {
    try {
      await write();
      await index.invalidateQueries({ queryKey: key });
      await index.invalidateQueries({ queryKey: ['contacts', gatewayId, profileId] });
      return true;
    } catch (error) {
      notifyError(error, message);
      return false;
    }
  };

  return (
    <ul className="grid min-w-0 grid-cols-1 gap-px">
      {sorted.map((session) => (
        <ChatRow
          key={session.id}
          compact
          name={conversationName(session, { profiles, projects: [], contacts })}
          icon={session.channel === 'whatsapp' ? <WhatsAppLogo size={13} /> : undefined}
          at={lastAt(session)}
          selected={false}
          unread={unread(session)}
          working={runs.some(
            (run) =>
              run.sessionId === session.id && (run.status === 'running' || run.status === 'queued'),
          )}
          waiting={runs.some((run) => run.sessionId === session.id && run.status === 'waiting')}
          pinned={session.pinned}
          open={() => open(session.id)}
          pin={() =>
            void save(
              () => api.setSessionPin(profileId, session.id, !session.pinned),
              'The chat could not be pinned.',
            )
          }
          renaming={renameFor(session, contacts, api, profileId, save)}
          remove={() =>
            save(() => api.deleteSession(profileId, session.id), 'The chat could not be deleted.')
          }
        />
      ))}
    </ul>
  );
}

function renameFor(
  session: Session,
  contacts: Contact[],
  api: GatewayApi,
  profileId: string,
  save: (write: () => Promise<unknown>, message: string) => Promise<boolean>,
): Renaming | undefined {
  if (session.channel === GATEWAY_SESSION_CHANNEL) {
    return {
      what: 'chat',
      maxLength: 160,
      rename: (title) =>
        save(
          () => api.renameSession(profileId, session.id, title),
          'The chat could not be renamed.',
        ),
    };
  }
  const contact = renamedContact(session, contacts);
  if (!contact) return undefined;
  return {
    what: 'contact',
    maxLength: 100,
    rename: (title) =>
      save(
        () => api.updateContact(profileId, contact.id, { displayName: title }),
        'The contact could not be renamed.',
      ),
  };
}
