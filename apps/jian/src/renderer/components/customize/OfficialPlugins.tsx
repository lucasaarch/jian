import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Plug } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import { localMcpApi, type OfficialPlugin, officialPluginsApi } from '../../api/local-mcp';
import atlassian from '../../assets/plugin-logos/atlassian.svg?no-inline';
import github from '../../assets/plugin-logos/github.svg?no-inline';
import linear from '../../assets/plugin-logos/linear.svg?no-inline';
import notion from '../../assets/plugin-logos/notion.svg?no-inline';
import whatsapp from '../../assets/plugin-logos/whatsapp.svg?no-inline';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { cloudStatusQuery } from '../../queries/cloud-plugins';
import { resetProjectRepositories } from '../../queries/project-repositories';
import { ToolbarItem } from '../shell/slots';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { InputField } from '../ui/InputField';
import { Overlay } from '../ui/Overlay';
import { Page } from '../ui/Page';
import { CatalogGrid } from './CatalogGrid';
import { CloudPluginAccounts } from './CloudPluginAccounts';
import { CloudPluginConnect } from './CloudPluginConnect';
import { NotionCloudPlugin } from './NotionCloudPlugin';
import {
  OfficialPluginApplication,
  OfficialPluginExampleDialog,
  OfficialPluginExamples,
  OfficialPluginMark,
} from './OfficialPluginDetails';
import { PersonalWhatsApp } from './PersonalWhatsApp';
import { PluginCatalogRow } from './PluginCatalogRow';
import { type PluginToolbar, pluginIntro } from './PluginCatalogToolbar';
import { PluginInformation } from './PluginInformation';

const logos = { github, linear, atlassian };
const cloudGithub: OfficialPlugin = {
  id: 'github',
  name: 'GitHub',
  category: 'Developer Tools',
  description: 'List repositories from your linked GitHub installations.',
  tokenLabel: 'Personal access token',
  documentation: 'https://docs.github.com/en/apps',
};

export function OfficialPlugins({
  toolbar,
  gatewayId,
  accountControls,
  query: search,
  onQueryChange: setSearch,
  agents,
  agentsPending,
  onStartExample,
}: {
  toolbar: PluginToolbar;
  gatewayId: string;
  accountControls: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  agents: readonly WorkspaceAgent[];
  agentsPending: boolean;
  onStartExample: (agent: WorkspaceAgent, prompt: string) => void;
}) {
  const qc = useQueryClient();
  const [notionOpen, setNotionOpen] = useState(false);
  const local = gatewayId === LOCAL_GATEWAY_ID;
  const cloud = useQuery(cloudStatusQuery(gatewayId));
  const cloudConfigured = cloud.data?.status === 'connected';
  const [personalOpen, setPersonalOpen] = useState(false);
  const [selected, setSelected] = useState<OfficialPlugin>();
  const [connecting, setConnecting] = useState(false);
  const [remove, setRemove] = useState<string>();
  const [category, setCategory] = useState('');
  const [example, setExample] = useState<string>();
  const [application, setApplication] = useState(false);
  const plugins = useQuery({
    queryKey: ['official-plugins'],
    queryFn: ({ signal }) => officialPluginsApi.list(signal),
    enabled: local,
  });
  const accountsKey = ['local-mcp-servers'] as const;
  const accounts = useQuery({
    queryKey: accountsKey,
    queryFn: ({ signal }) => localMcpApi.list(signal),
    enabled: local,
  });
  const disconnect = useMutation({
    mutationFn: localMcpApi.disconnect,
    onSuccess: async () => {
      setRemove(undefined);
      await Promise.all([
        qc.invalidateQueries({ queryKey: accountsKey }),
        resetProjectRepositories(qc, LOCAL_GATEWAY_ID),
      ]);
    },
  });

  if (notionOpen)
    return <NotionCloudPlugin gatewayId={gatewayId} onBack={() => setNotionOpen(false)} />;

  if (personalOpen)
    return (
      <PersonalWhatsApp
        agents={agents}
        onBack={() => setPersonalOpen(false)}
        onStartExample={onStartExample}
      />
    );

  if (selected) {
    const logo = logos[selected.id];
    const pluginAccounts =
      accounts.data?.filter(({ officialPlugin }) => officialPlugin === selected.id) ?? [];
    const onBack = () => {
      setConnecting(false);
      setExample(undefined);
      setApplication(false);
      setSelected(undefined);
    };
    return (
      <>
        <ToolbarItem placement="start">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
            <button type="button" onClick={onBack} className="truncate text-muted hover:text-ink">
              Plugins
            </button>
            <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
            <span aria-current="page" className="truncate text-ink">
              {selected.name}
            </span>
          </nav>
        </ToolbarItem>
        <Page
          title={selected.name}
          leading={
            <OfficialPluginMark plugin={selected.id} logo={logo} className="size-9 shrink-0" />
          }
          badge={
            <span className="rounded-full bg-glass-press px-2 py-0.5 text-xs text-muted">Jian</span>
          }
          byline={`By Jian · ${selected.description}`}
          titleActions={
            selected.id === 'github' && !cloudConfigured ? (
              accountControls
            ) : (
              <Button
                type="button"
                variant="primary"
                size="field"
                onClick={() => setConnecting(true)}
              >
                {pluginAccounts.length ? 'Connect another account' : 'Connect'}
              </Button>
            )
          }
        >
          <div className="grid gap-8">
            <OfficialPluginExamples plugin={selected} logo={logo} onChoose={setExample} />
            {pluginAccounts.length ? (
              <section aria-label="Connected Accounts" className="grid gap-2">
                <h2 className="text-sm font-medium">
                  Connected Accounts <span className="text-muted">({pluginAccounts.length})</span>
                </h2>
                {accounts.isPending ? (
                  <p role="status" className="text-sm text-muted">
                    Loading accounts…
                  </p>
                ) : accounts.isError ? (
                  <p role="alert" className="text-sm text-muted">
                    Could not load the connected accounts.
                  </p>
                ) : null}
                {pluginAccounts.map(({ name }) => (
                  <Card key={name} className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{name}</p>
                      <p className="text-sm text-muted">Configured</p>
                    </div>
                    <Button
                      type="button"
                      size="field"
                      onClick={() => {
                        disconnect.reset();
                        setRemove(name);
                      }}
                    >
                      Disconnect
                    </Button>
                  </Card>
                ))}
              </section>
            ) : null}
            {selected.id === 'github' && cloudConfigured ? (
              <CloudPluginAccounts gatewayId={gatewayId} plugin="github" />
            ) : null}
            {local ? (
              <OfficialPluginApplication
                plugin={selected}
                logo={logo}
                accounts={pluginAccounts}
                open={application}
                onOpenChange={setApplication}
              />
            ) : null}
            <PluginInformation plugin={selected} />
          </div>
        </Page>
        <OfficialPluginExampleDialog
          agents={agents}
          loading={agentsPending}
          open={example !== undefined}
          onOpenChange={(open) => {
            if (!open) setExample(undefined);
          }}
          onChoose={(agent) => {
            if (example === undefined) return;
            onStartExample(agent, example);
            setExample(undefined);
          }}
        />
        {connecting ? (
          <Overlay
            open={connecting}
            onOpenChange={setConnecting}
            title={`Connect ${selected.name}`}
            size="form"
          >
            <div className="p-7">
              {selected.id === 'github' ? (
                <CloudPluginConnect
                  gatewayId={gatewayId}
                  plugin="github"
                  onConnected={() => setConnecting(false)}
                />
              ) : (
                <ConnectOfficialPlugin
                  plugin={selected}
                  onConnected={async () => {
                    await Promise.all([
                      qc.invalidateQueries({ queryKey: accountsKey }),
                      ...(selected.id === 'github'
                        ? [resetProjectRepositories(qc, LOCAL_GATEWAY_ID)]
                        : []),
                    ]);
                    setConnecting(false);
                  }}
                />
              )}
            </div>
          </Overlay>
        ) : null}
        <DeleteConfirmationDialog
          name={remove ?? ''}
          open={!!remove}
          onOpenChange={(open) => {
            if (!open) setRemove(undefined);
          }}
          title="Disconnect account"
          action="Disconnect"
          busy={disconnect.isPending}
          error={disconnect.error?.message}
          onConfirm={() => {
            if (remove) disconnect.mutate(remove);
          }}
        >
          This removes the connection and its saved credential.
        </DeleteConfirmationDialog>
      </>
    );
  }

  const needle = search.toLowerCase().trim();
  const catalog = local ? (plugins.data ?? []) : cloudConfigured ? [cloudGithub] : [];
  const categories = [
    ...new Set([
      'Communication',
      ...(cloudConfigured ? ['Productivity'] : []),
      ...catalog.map(({ category: group }) => group),
    ]),
  ].sort();
  const showWhatsApp =
    local &&
    (!category || category === 'Communication') &&
    'whatsapp personal messages communication'.includes(needle);
  const showNotion =
    cloudConfigured &&
    (!category || category === 'Productivity') &&
    'notion productivity search pages workspace'.includes(needle);
  const matching = catalog.filter(
    ({ name, description, category: group }) =>
      (!category || group === category) &&
      `${name} ${description} ${group}`.toLowerCase().includes(needle),
  );
  const failure = plugins.error ?? accounts.error;
  return (
    <Page
      title="Plugins"
      intro={pluginIntro}
      actions={accountControls}
      toolbar={toolbar({
        query: search,
        onQueryChange: setSearch,
        categories,
        category,
        onCategoryChange: setCategory,
      })}
    >
      {local && (plugins.isPending || accounts.isPending) ? (
        <p role="status" className="text-sm text-muted">
          Loading plugins…
        </p>
      ) : null}
      {failure ? (
        <Card role="alert">
          <p>{failure.message}</p>
          <Button
            type="button"
            onClick={() => {
              void plugins.refetch();
              void accounts.refetch();
            }}
          >
            Retry
          </Button>
        </Card>
      ) : null}
      {showWhatsApp ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-medium">Communication</h2>
          <CatalogGrid catalog>
            <PluginCatalogRow
              name="WhatsApp"
              icon={<img src={whatsapp} alt="" className="size-7" />}
              description="Read conversations and send messages from your personal account."
              byline="Plugin · By Jian"
              onOpen={() => setPersonalOpen(true)}
            />
          </CatalogGrid>
        </section>
      ) : null}
      {(!local || (plugins.isSuccess && accounts.isSuccess)) &&
      !matching.length &&
      !showWhatsApp &&
      !showNotion ? (
        needle || category ? (
          <NoMatches
            title="No matching plugins"
            onClear={() => {
              setSearch('');
              setCategory('');
            }}
          />
        ) : (
          <EmptyState
            placement="page"
            icon={Plug}
            title="No plugins available"
            description={
              local
                ? 'This gateway has no official plugins.'
                : 'Sign in to Jian Cloud to connect plugins to this gateway.'
            }
          />
        )
      ) : null}
      {[
        ...new Set([
          ...matching.map(({ category }) => category),
          ...(showNotion ? ['Productivity'] : []),
        ]),
      ]
        .sort()
        .map((category) => (
          <section key={category} className="grid gap-2">
            <h2 className="text-sm font-medium">{category}</h2>
            <CatalogGrid catalog>
              {category === 'Productivity' && showNotion ? (
                <PluginCatalogRow
                  name="Notion"
                  icon={<img src={notion} alt="" className="size-7 dark:invert" />}
                  description="Search pages shared with your Notion integration."
                  byline="Plugin · By Jian"
                  onOpen={() => setNotionOpen(true)}
                />
              ) : null}
              {matching
                .filter((plugin) => plugin.category === category)
                .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
                .map((plugin) => {
                  const logo = logos[plugin.id];
                  const count =
                    accounts.data?.filter(({ officialPlugin }) => officialPlugin === plugin.id)
                      .length ?? 0;
                  return (
                    <PluginCatalogRow
                      key={plugin.id}
                      name={plugin.name}
                      icon={
                        logo ? (
                          <OfficialPluginMark plugin={plugin.id} logo={logo} className="size-7" />
                        ) : (
                          <Plug size={20} aria-hidden="true" />
                        )
                      }
                      description={plugin.description}
                      byline="Plugin · By Jian"
                      badge={
                        count ? (
                          <span className="shrink-0 rounded-full bg-glass-press px-2 text-xs text-muted">
                            {count} configured
                          </span>
                        ) : undefined
                      }
                      onOpen={() => setSelected(plugin)}
                    />
                  );
                })}
            </CatalogGrid>
          </section>
        ))}
    </Page>
  );
}

function ConnectOfficialPlugin({
  plugin,
  onConnected,
}: {
  plugin: OfficialPlugin;
  onConnected: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    setError(undefined);
    setSaved(false);
    setPending(true);
    try {
      await officialPluginsApi.connect(plugin.id, {
        name: String(form.get('name')).trim() || undefined,
        bearerToken: String(form.get('token')).trim(),
      });
      element.reset();
      setSaved(true);
      await onConnected();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not configure the connector.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <form className="grid gap-3" onSubmit={submit}>
        <h2 className="font-medium">Connect an account</h2>
        <p className="text-sm text-muted">
          Use a credential limited to the resources and actions you want agents to access.
        </p>
        <fieldset disabled={pending} className="grid gap-3">
          <InputField
            label="Account name (optional)"
            name="name"
            maxLength={32}
            pattern="[a-z][a-z0-9_\\-]{0,31}"
            placeholder={plugin.id}
          />
          <InputField
            label={plugin.tokenLabel}
            name="token"
            type="password"
            autoComplete="off"
            required
            minLength={8}
            maxLength={4096}
          />
        </fieldset>
        <a
          className="text-sm text-accent underline"
          href={plugin.documentation}
          target="_blank"
          rel="noreferrer"
        >
          Credential setup
        </a>
        {error ? (
          <p role="alert" className="text-sm text-bad-ink">
            {error}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-sm text-muted">
            Account saved. Jian checks its tools when an agent uses them.
          </p>
        ) : null}
        <Button type="submit" variant="primary" disabled={pending}>
          Connect
        </Button>
      </form>
    </Card>
  );
}
