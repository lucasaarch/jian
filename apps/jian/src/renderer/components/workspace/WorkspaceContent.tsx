import { useQuery } from '@tanstack/react-query';
import { Bot, LoaderCircle, Plus } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { WorkspaceShellModel } from '../../hooks/workspace/useWorkspaceShell';
import { agentSections } from '../../lib/workspace/places';
import { channelsQuery, contactsQuery } from '../../queries/channels';
import { conversationsQuery } from '../../queries/conversations';
import { ChannelsPage } from '../channels/ChannelsPage';
import { ContactHistory } from '../channels/ContactHistory';
import { ContactsPage } from '../channels/ContactsPage';
import { contactName } from '../channels/contactLabels';
import { AgentPage } from '../chat/AgentPage';
import { PluginsWorkspace } from '../customize/PluginsWorkspace';
import { SkillsWorkspace } from '../customize/SkillsWorkspace';
import { GroupsPage } from '../groups/GroupsPage';
import { LocalImportPage } from '../imports/LocalImportPage';
import { MachinesSettings } from '../machines/MachinesSettings';
import { MemoriesPage } from '../memories/MemoriesPage';
import { ProvidersSettings } from '../providers/ProvidersSettings';
import { SchedulesPage } from '../schedules/SchedulesPage';
import { AgentDefaultsPage } from '../settings/AgentDefaultsPage';
import { AgentSkillsPage } from '../settings/AgentSkillsPage';
import { AppearanceSettings } from '../settings/AppearanceSettings';
import { DefaultsSettings } from '../settings/DefaultsSettings';
import { GeneralSettings } from '../settings/GeneralSettings';
import { ToolbarItem } from '../shell/slots';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';

const pageTitle = {
  artifacts: 'Artifacts',
  plugins: 'Plugins',
  skills: 'Skills',
};

export function WorkspaceContent({
  model,
  onCreate,
}: {
  model: WorkspaceShellModel;
  onCreate?: () => void;
}) {
  const still = useReducedMotion();
  const {
    navigation: { place, go, back },
    selected,
    conversationId,
    composerFocus,
    agentsPending,
    openConversation,
  } = model;

  switch (place.kind) {
    case 'agent-page': {
      const title = agentSections[place.section];
      if (selected) {
        return (
          <>
            <ToolbarItem placement="start">
              <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
                <button
                  type="button"
                  onClick={() => model.agentList.onSelect(selected)}
                  className="min-w-0 truncate rounded-control text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                  title={selected.name}
                >
                  {selected.name}
                </button>
                <span aria-hidden="true" className="shrink-0 text-muted">
                  /
                </span>
                <span aria-current="page" className="shrink-0 text-ink">
                  {title}
                </span>
              </nav>
            </ToolbarItem>
            {place.section === 'defaults' ? (
              <AgentDefaultsPage agent={selected} />
            ) : place.section === 'skills' ? (
              <AgentSkillsPage
                agent={selected}
                onManage={() =>
                  go({ kind: 'customize', section: 'skills', gatewayId: selected.gatewayId })
                }
              />
            ) : place.section === 'channels' ? (
              <ChannelsPage agent={selected} />
            ) : place.section === 'contacts' ? (
              <ContactsPage agent={selected} onOpenConversation={openConversation} />
            ) : place.section === 'schedules' ? (
              <SchedulesPage agent={selected} />
            ) : (
              <MemoriesPage agent={selected} />
            )}
          </>
        );
      }
      return (
        <Page title={title}>
          <p role="status" className="text-sm text-muted">
            {agentsPending ? 'Loading agent…' : 'This agent is unavailable.'}
          </p>
        </Page>
      );
    }
    case 'groups':
      return <GroupsPage gateways={model.agentList.gateways} navigation={model.navigation} />;
    case 'artifacts':
      return <Page title={pageTitle.artifacts} />;
    case 'customize': {
      const title = pageTitle[place.section];
      if (place.importing) return <LocalImportPage outer={{ label: title, onGo: back }} />;
      const onImport = () => go({ ...place, importing: true });
      if (place.section === 'plugins') {
        return (
          <PluginsWorkspace
            gateways={model.writableGateways}
            onImport={onImport}
            agents={model.localAgents}
            agentsPending={model.localAgentsPending}
            onStartExample={model.startPluginExample}
          />
        );
      }
      return (
        <SkillsWorkspace
          gateways={model.writableGateways}
          initialGatewayId={place.gatewayId}
          onImport={onImport}
        />
      );
    }
    case 'settings': {
      if (place.section === 'appearance') return <AppearanceSettings />;
      const gateways = model.agentList.gateways;
      if (place.section === 'machines') return <MachinesSettings gateways={gateways} />;
      if (place.section === 'defaults' || place.section === 'providers') {
        const connections = gateways.map(({ connection }) => connection);
        return place.section === 'defaults' ? (
          <DefaultsSettings gateways={connections} />
        ) : (
          <ProvidersSettings gateways={connections} />
        );
      }
      return <GeneralSettings />;
    }
    default:
      return (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <AnimatePresence>
            {!selected && agentsPending ? (
              <motion.div
                key="agents-pending"
                role="status"
                aria-label="Loading agents"
                className="pointer-events-none absolute inset-0 grid place-items-center text-muted"
                initial={{ opacity: still ? 1 : 0 }}
                animate={{
                  opacity: 1,
                  transition: { duration: still ? 0 : 0.14, delay: still ? 0 : 0.08 },
                }}
                exit={{ opacity: 0, transition: { duration: still ? 0 : 0.12 } }}
              >
                <LoaderCircle size={18} className="motion-safe:animate-spin" aria-hidden="true" />
              </motion.div>
            ) : null}
          </AnimatePresence>
          {selected ? (
            <WorkspaceConversation
              gatewayId={selected.gatewayId}
              agent={selected}
              conversationId={conversationId}
              composerFocus={composerFocus}
              initialDraft={model.initialDraft}
              onOpenConversation={openConversation}
              localSources={model.agentList.gateways.some(
                ({ connection }) =>
                  connection.id === selected.gatewayId && connection.kind === 'local',
              )}
            />
          ) : !agentsPending ? (
            <div className="grid min-w-0 flex-1 grid-cols-1 place-items-center overflow-y-auto p-6">
              <EmptyState
                icon={Bot}
                title="No agents yet"
                description="Create your first agent to start a conversation."
                action={
                  <Button type="button" variant="primary" disabled={!onCreate} onClick={onCreate}>
                    <Plus size={16} aria-hidden="true" />
                    Create agent
                  </Button>
                }
              />
            </div>
          ) : null}
        </div>
      );
  }
}

function WorkspaceConversation(props: React.ComponentProps<typeof AgentPage>) {
  const { agent, gatewayId, conversationId, composerFocus } = props;
  const threads = useQuery(conversationsQuery(gatewayId, agent.id));
  const thread = threads.data?.find((item) => item.id === conversationId);
  // Older threads may be outside the sidebar's recent window.
  const fallback = Boolean(conversationId && threads.isSuccess && !thread);
  const contacts = useQuery({ ...contactsQuery(gatewayId, agent.id), enabled: fallback });
  const contact = fallback
    ? contacts.data?.find((item) => item.conversationId === conversationId)
    : undefined;
  const channels = useQuery({ ...channelsQuery(gatewayId, agent.id), enabled: Boolean(contact) });
  const channel =
    thread?.channel ??
    (contact ? channels.data?.find((item) => item.id === contact.channelId)?.type : undefined);
  if (conversationId && (channel === 'telegram' || channel === 'whatsapp'))
    return (
      <ContactHistory
        key={conversationId}
        agent={agent}
        gatewayId={gatewayId}
        channel={channel}
        lastCompletedAt={thread?.lastCompletedAt}
        title={thread?.title || (contact ? contactName(contact) : agent.name)}
        conversationId={conversationId}
        composerFocus={composerFocus}
      />
    );
  return <AgentPage {...props} />;
}
