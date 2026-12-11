import { Bot, Download, LoaderCircle, Plus } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { WorkspaceShellModel } from '../../hooks/workspace/useWorkspaceShell';
import { useThemeStore } from '../../stores/themeStore';
import { AgentPage } from '../chat/AgentPage';
import { LocalImportPage } from '../imports/LocalImportPage';
import { MachinesSettings } from '../machines/MachinesSettings';
import { ProvidersSettings } from '../providers/ProvidersSettings';
import { DefaultsSettings } from '../settings/DefaultsSettings';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';

const pageTitle = {
  artifacts: 'Artifacts',
  general: 'General',
  updates: 'Updates',
  plugins: 'Plugins',
  skills: 'Skills',
};

function Appearance() {
  const choice = useThemeStore((state) => state.choice);
  const choose = useThemeStore((state) => state.choose);

  return (
    <fieldset className="flex items-center justify-between gap-3 rounded-2xl border border-glass-edge px-4 py-3">
      <span id="appearance-label" className="text-sm">
        Appearance
      </span>
      <select
        aria-labelledby="appearance-label"
        value={choice}
        onChange={(event) => {
          const theme = event.target.value;
          if (theme === 'system' || theme === 'light' || theme === 'dark') choose(theme);
        }}
        className="rounded-lg border border-glass-edge bg-glass px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-accent"
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </fieldset>
  );
}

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
      return (
        <Page title={pageTitle[place.section]}>
          {place.section === 'general' ? <Appearance /> : null}
        </Page>
      );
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
