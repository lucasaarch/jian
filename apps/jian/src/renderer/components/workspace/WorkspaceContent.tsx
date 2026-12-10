import type { WorkspaceShellModel } from '../../hooks/useWorkspaceShell';
import { useThemeStore } from '../../stores/themeStore';
import { Button } from '../Button';
import { Page } from '../Page';
import { EditAgentPage } from './AgentEditor';
import { AgentPage } from './AgentPage';

const pageTitle = {
  artifacts: 'Artifacts',
  general: 'General',
  updates: 'Updates',
  providers: 'Providers',
  machines: 'Machines',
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
  onCreate: () => void;
}) {
  const {
    navigation: { place },
    selected,
    configuring,
    conversationId,
    agentList,
    openSavedAgent,
    openConversation,
  } = model;

  switch (place.kind) {
    case 'artifacts':
      return <Page title={pageTitle.artifacts} />;
    case 'customize':
      return <Page title={pageTitle[place.section]} />;
    case 'settings':
      return (
        <Page title={pageTitle[place.section]}>
          {place.section === 'general' ? <Appearance /> : null}
        </Page>
      );
    default:
      if (selected && configuring) {
        return (
          <EditAgentPage
            gatewayId={selected.gatewayId}
            agentId={selected.id}
            name={selected.name}
            onSaved={openSavedAgent}
          />
        );
      }
      if (selected) {
        return (
          <AgentPage
            gatewayId={selected.gatewayId}
            agent={selected}
            conversationId={conversationId}
            onOpenConversation={openConversation}
          />
        );
      }
      return (
        <div className="grid flex-1 place-items-center p-6">
          {agentList.pending ? (
            <p role="status" className="text-sm text-muted">
              Loading agents…
            </p>
          ) : (
            <div className="grid justify-items-center gap-4 text-center">
              <p className="text-sm text-muted">There is nobody here.</p>
              <Button type="button" disabled={!agentList.canCreate} onClick={onCreate}>
                Make an agent
              </Button>
            </div>
          )}
        </div>
      );
  }
}
