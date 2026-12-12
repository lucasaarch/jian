import { Bot, Download, LoaderCircle, Plus } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { WorkspaceShellModel } from '../../hooks/workspace/useWorkspaceShell';
import { AgentPage } from '../chat/AgentPage';
import { LocalImportPage } from '../imports/LocalImportPage';
import { MachinesSettings } from '../machines/MachinesSettings';
import { ProvidersSettings } from '../providers/ProvidersSettings';
import { AppearanceSettings } from '../settings/AppearanceSettings';
import { DefaultsSettings } from '../settings/DefaultsSettings';
import { GeneralSettings } from '../settings/GeneralSettings';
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
    case 'artifacts':
      return <Page title={pageTitle.artifacts} />;
    case 'customize': {
      const title = pageTitle[place.section];
      if (place.importing) return <LocalImportPage outer={{ label: title, onGo: back }} />;
      return (
        <Page
          title={title}
          toolbar={
            <Button
              type="button"
              size="field"
              className="ml-auto"
              onClick={() => go({ ...place, importing: true })}
            >
              <Download size={14} aria-hidden="true" />
              Import
            </Button>
          }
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
            <AgentPage
              gatewayId={selected.gatewayId}
              agent={selected}
              conversationId={conversationId}
              composerFocus={composerFocus}
              onOpenConversation={openConversation}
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
