import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronRight, Plug } from 'lucide-react';
import { useState } from 'react';
import { type OfficialPlugin, officialPluginsApi } from '../../api/local-mcp';
import background from '../../assets/plugin-logos/examples-background.jpg?no-inline';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { AgentFace } from '../avatar/AgentFace';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Overlay } from '../ui/Overlay';
import { SearchField } from '../ui/SearchField';

const examples: Record<OfficialPlugin['id'], readonly string[]> = {
  github: [
    'Summarize the open pull requests in a repository, including their reviews and checks.',
    'Read a GitHub issue and draft a concise response to the discussion.',
    'Review a GitHub pull request and highlight risks and missing tests in the changed code.',
  ],
  atlassian: [
    'Find Jira issues about the billing migration and group open blockers by project.',
    'Summarize the incident response guide from the Engineering space in Confluence.',
    'Check Jira for an existing issue about duplicate receipts and draft one if needed.',
  ],
  linear: [
    'Find open issues in Linear team ENG about sign-in and group them by issue type.',
    'Summarize the issues in my Onboarding project that need attention this week.',
    'Find an issue that covers missing error messages on the sign-in form.',
  ],
};

export function OfficialPluginMark({
  plugin,
  logo,
  className,
}: {
  plugin: OfficialPlugin['id'];
  logo: string;
  className: string;
}) {
  return (
    <img
      src={logo}
      alt=""
      className={`${className}${plugin === 'atlassian' ? '' : ' dark:invert'}`}
    />
  );
}

export function OfficialPluginExamples({
  plugin,
  logo,
  onChoose,
}: {
  plugin: OfficialPlugin;
  logo: string;
  onChoose: (prompt: string) => void;
}) {
  return (
    <section aria-label="Example requests" className="grid min-w-0 gap-2">
      <h2 className="text-sm font-medium">Try asking</h2>
      <div className="relative isolate overflow-hidden rounded-3xl border border-glass-edge bg-surface">
        <img src={background} alt="" className="absolute inset-0 size-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-br from-surface/70 via-surface/50 to-indigo-950/60" />
        <ul className="relative mx-auto grid w-full max-w-3xl gap-3 p-4 sm:p-6">
          {examples[plugin.id].map((prompt) => (
            <li key={prompt}>
              <button
                type="button"
                onClick={() => onChoose(prompt)}
                aria-label={`Use example for ${plugin.name}: ${prompt}`}
                className="group flex min-h-16 w-full items-center gap-3 rounded-2xl border border-glass-edge/70 bg-canvas/75 px-4 py-3 text-left text-sm leading-relaxed text-ink shadow-glass backdrop-blur-md transition-colors hover:bg-canvas/90 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <OfficialPluginMark plugin={plugin.id} logo={logo} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">{prompt}</span>
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-glass-press transition-colors group-hover:bg-glass-hover">
                  <ArrowRight size={16} aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function OfficialPluginExampleDialog({
  agents,
  loading,
  open,
  onOpenChange,
  onChoose,
}: {
  agents: readonly WorkspaceAgent[];
  loading: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (agent: WorkspaceAgent) => void;
}) {
  return (
    <Overlay open={open} onOpenChange={onOpenChange} title="Choose an agent" size="form">
      <div className="grid gap-4 p-6">
        <header className="grid gap-1 pr-8">
          <h2 className="text-lg font-semibold tracking-tight">Choose an agent</h2>
          <p className="text-sm text-muted">
            Open a new chat with this request as a draft. Nothing is sent until you send it.
          </p>
        </header>
        {agents.length ? (
          <ul className="divide-y divide-glass-edge overflow-hidden rounded-panel border border-glass-edge bg-panel">
            {agents.map((agent) => (
              <li key={agent.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                  aria-label={`Choose ${agent.name}`}
                  onClick={() => onChoose(agent)}
                >
                  <AgentFace agent={agent} className="size-9" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{agent.name}</span>
                    {agent.role ? (
                      <span className="block truncate text-xs text-muted">{agent.role}</span>
                    ) : null}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="text-muted" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Card className="text-sm text-muted">
            {loading ? 'Loading agents…' : 'Create a local agent before using an example request.'}
          </Card>
        )}
      </div>
    </Overlay>
  );
}

export function OfficialPluginApplication({
  plugin,
  logo,
  accounts,
  open,
  onOpenChange,
}: {
  plugin: OfficialPlugin;
  logo: string;
  accounts: readonly { name: string }[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const title = `${plugin.name} App`;
  return (
    <section aria-label="Applications" className="grid gap-2">
      <h2 className="text-sm font-medium">
        Applications <span className="text-muted">(1)</span>
      </h2>
      <Card padding="none">
        <button
          type="button"
          className="flex w-full items-center gap-3 rounded-panel p-3 text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => onOpenChange(true)}
        >
          <OfficialPluginMark plugin={plugin.id} logo={logo} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{title}</span>
            <span className="block text-xs text-muted">
              MCP · {accounts.length ? 'Account configured' : 'Connection required'}
            </span>
          </span>
          <ChevronRight size={16} aria-hidden="true" className="text-muted" />
        </button>
      </Card>
      <Overlay open={open} onOpenChange={onOpenChange} title={title} size="page">
        <div className="grid gap-4 p-7">
          <header className="flex items-start gap-3 pr-8">
            <OfficialPluginMark plugin={plugin.id} logo={logo} className="size-6 shrink-0" />
            <div>
              <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
              <p className="text-sm text-muted">{plugin.description}</p>
            </div>
          </header>
          <Card className="flex items-start gap-3 text-sm text-muted">
            <Plug size={18} aria-hidden="true" className="shrink-0" />
            <p>
              The tools available to an agent depend on the connected account and its permissions.
              You can list tools here without running them.
            </p>
          </Card>
          {open && accounts.length ? (
            <OfficialPluginTools plugin={plugin} accounts={accounts} />
          ) : accounts.length ? null : (
            <p className="text-sm text-muted">
              Connect an account from the plugin page to use this app.
            </p>
          )}
        </div>
      </Overlay>
    </section>
  );
}

function OfficialPluginTools({
  plugin,
  accounts,
}: {
  plugin: OfficialPlugin;
  accounts: readonly { name: string }[];
}) {
  const [account, setAccount] = useState<string>();
  const [search, setSearch] = useState('');
  const selected = accounts.find(({ name }) => name === account)?.name;
  const catalog = useQuery({
    queryKey: ['official-plugin-tools', plugin.id, selected],
    queryFn: ({ signal }) => officialPluginsApi.tools(plugin.id, selected ?? '', signal),
    enabled: selected !== undefined,
    retry: false,
  });
  const needle = search.trim().toLowerCase();
  const visible = catalog.data?.filter(({ name, description }) =>
    `${name} ${description}`.toLowerCase().includes(needle),
  );
  return (
    <section aria-label="Tools" className="grid gap-3">
      <h3 className="text-sm font-medium">Tools</h3>
      <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
        <legend className="sr-only">Connected accounts</legend>
        {accounts.map(({ name }) => (
          <Button
            key={name}
            type="button"
            aria-pressed={selected === name}
            onClick={() => {
              setSearch('');
              if (selected === name) void catalog.refetch();
              else setAccount(name);
            }}
          >
            List tools for {name}
          </Button>
        ))}
      </fieldset>
      {catalog.isFetching ? (
        <p role="status" className="text-sm text-muted">
          Loading tools…
        </p>
      ) : null}
      {catalog.isError ? (
        <p role="alert" className="text-sm text-muted">
          Could not load tools for this account.
        </p>
      ) : null}
      {catalog.isSuccess ? (
        <>
          <SearchField label="Search tools" value={search} onChange={setSearch} />
          {visible?.length ? (
            <ul className="divide-y divide-glass-edge overflow-hidden rounded-panel border border-glass-edge">
              {visible.map(({ name, description }) => (
                <li key={name} className="grid gap-1 p-3">
                  <span className="break-all text-sm font-medium">{name}</span>
                  {description ? <span className="text-xs text-muted">{description}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">
              {catalog.data.length
                ? 'No tools match this search.'
                : 'No tools were returned. Check the connection and its permissions.'}
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
