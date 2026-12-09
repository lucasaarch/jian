import type { AgentSummary, ConnectorAccountView, PluginView } from '@jian/protocol';
import { BookOpen, ChevronRight, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { BrowserPhase } from '../../hooks/useBrowserConnect';
import { useShellStore } from '../../stores/shellStore';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { GroupedRow, GroupedRows } from '../GroupedRows';
import { MarkdownReader } from '../MarkdownReader';
import { Page } from '../Page';
import { SearchField } from '../SearchField';
import { Inspector, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ToolbarButton';
import { ConnectFields } from './ConnectFields';
import { ConnectInBrowser } from './ConnectInBrowser';
import { PluginAccounts } from './PluginAccounts';
import { PluginExampleBotDialog } from './PluginExampleBotDialog';
import { PluginExamples } from './PluginExamples';
import { PluginInformation } from './PluginInformation';
import { PluginMark } from './PluginMark';
import { PluginOriginBadge } from './PluginOriginBadge';
import { pluginDetails } from './pluginDetails';

type PluginSkill = {
  name: string;
  displayName: string;
  description: string;
  instructions: string;
};

/** The connection state and capabilities of one native plugin, on its own route. */
export function PluginDetailPage({
  plugin,
  accounts,
  fields,
  browser,
  onBack,
  onDisconnect,
  onRenameAccount,
  renaming,
  agents,
  onStartExample,
}: {
  plugin: PluginView;
  accounts: ConnectorAccountView[];
  fields: {
    busy: boolean;
    error: unknown;
    onConnect: (settings: Record<string, string>) => void;
  };
  browser: {
    phase: BrowserPhase;
    ready: boolean;
    starting: boolean;
    error: unknown;
    onStart: () => void;
    onReopen: () => void;
    onCancel: () => void;
  };
  onBack: () => void;
  onDisconnect: (account: ConnectorAccountView) => void;
  onRenameAccount: (account: ConnectorAccountView, name: string) => Promise<void>;
  renaming: boolean;
  agents: AgentSummary[];
  onStartExample: (agentId: string, prompt: string) => void;
}) {
  const composioMcp = plugin.id === 'composio';
  const legacyComposioAccounts = composioMcp
    ? accounts.filter(({ kind }) => kind !== 'server')
    : [];
  const connected = composioMcp
    ? accounts.some(({ kind }) => kind === 'server')
    : accounts.length > 0;
  const [connectOpen, setConnectOpen] = useState(false);
  const [capabilityOpen, setCapabilityOpen] = useState(false);
  const [examplePrompt, setExamplePrompt] = useState<string | null>(null);
  const [selectedSkill, setSelectedSkill] = useState<PluginSkill | null>(null);
  const skills = plugin.skills;
  const capabilityName = composioMcp ? 'Composio Connect' : `${plugin.name} App`;

  useEffect(() => {
    if (connected) setConnectOpen(false);
  }, [connected]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset plugin-specific inspector state when the route changes.
  useEffect(() => {
    setSelectedSkill(null);
    useShellStore.getState().set({ inspectorOpen: false });
  }, [plugin.id]);

  const connectAction =
    plugin.connectMode === 'browser' ? (
      <ConnectInBrowser
        compact
        name={plugin.name}
        again={connected}
        onClose={onBack}
        {...browser}
      />
    ) : !connected ? (
      <Button type="button" variant="primary" onClick={() => setConnectOpen(true)}>
        Connect
      </Button>
    ) : null;

  return (
    <>
      <ToolbarItem placement="start">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-[13px]">
          <button
            type="button"
            onClick={onBack}
            className="truncate text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            Plugins
          </button>
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span aria-current="page" className="truncate text-ink">
            {plugin.name}
          </span>
        </nav>
      </ToolbarItem>

      <Page
        title={plugin.name}
        leading={<PluginMark id={plugin.id} size={34} large />}
        badge={<PluginOriginBadge origin="jian" />}
        byline={
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">By Jian</span>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 flex-1 truncate">{plugin.description}</span>
          </span>
        }
        titleActions={connectAction}
      >
        <div className="grid gap-8">
          <PluginExamples
            pluginId={plugin.id}
            pluginName={plugin.name}
            examples={pluginDetails[plugin.id]?.examples ?? []}
            onChoose={setExamplePrompt}
          />

          {accounts.length > 0 ? (
            <section
              aria-label={composioMcp ? 'Connections' : 'Connected Accounts'}
              className="grid gap-2"
            >
              <h2 className="text-sm font-medium">
                {composioMcp ? 'Connections' : 'Connected Accounts'}{' '}
                <span className="text-muted">({accounts.length})</span>
              </h2>
              <PluginAccounts
                plugin={plugin.name}
                accounts={accounts}
                onDisconnect={onDisconnect}
                onRename={onRenameAccount}
                renaming={renaming}
              />
              {legacyComposioAccounts.length > 0 ? (
                <p className="text-xs leading-relaxed text-muted">
                  This older connection used a Composio project API key. Disconnect it after
                  connecting with OAuth above.
                </p>
              ) : null}
            </section>
          ) : null}

          {skills.length > 0 ? (
            <section aria-label="Skills" className="grid gap-2">
              <h2 className="text-sm font-medium">
                Skills <span className="text-muted">({skills.length})</span>
              </h2>
              <GroupedRows as="ul">
                {skills.map((skill) => (
                  <li key={skill.name}>
                    <GroupedRow
                      as="button"
                      type="button"
                      interactive
                      className="w-full"
                      onClick={() => {
                        setSelectedSkill(skill);
                        useShellStore.getState().set({ inspectorOpen: true });
                      }}
                    >
                      <BookOpen size={18} strokeWidth={1.6} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {skill.displayName}
                        </span>
                        <span className="block truncate text-xs text-muted">
                          {skill.description}
                        </span>
                      </span>
                      <ChevronRight size={16} aria-hidden="true" className="text-muted" />
                    </GroupedRow>
                  </li>
                ))}
              </GroupedRows>
            </section>
          ) : null}

          <section aria-label={composioMcp ? 'MCPs' : 'Applications'} className="grid gap-2">
            <h2 className="text-sm font-medium">
              {composioMcp ? 'MCPs' : 'Applications'} <span className="text-muted">(1)</span>
            </h2>
            <GroupedRows as="ul">
              <li>
                <GroupedRow
                  as="button"
                  type="button"
                  interactive
                  onClick={() => setCapabilityOpen(true)}
                  className="w-full"
                >
                  <PluginMark id={plugin.id} size={16} compact />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{capabilityName}</span>
                    {composioMcp ? (
                      <>
                        <span className="block text-xs text-muted">
                          OAuth · {plugin.tools.length} meta-tools
                        </span>
                        <code className="block truncate text-[11px] text-muted">
                          https://connect.composio.dev/mcp
                        </code>
                      </>
                    ) : (
                      <span className="block text-xs text-muted">
                        {plugin.tools.length} {plugin.tools.length === 1 ? 'tool' : 'tools'}
                      </span>
                    )}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="text-muted" />
                </GroupedRow>
              </li>
            </GroupedRows>
          </section>

          <PluginInformation plugin={plugin} />
        </div>
      </Page>

      {plugin.connectMode === 'fields' ? (
        <Dialog
          open={connectOpen}
          onOpenChange={setConnectOpen}
          title={`Connect ${plugin.name}`}
          size="form"
        >
          <div className="grid gap-5 p-7">
            <header className="grid gap-1">
              <h2 className="text-lg font-semibold tracking-tight">Connect {plugin.name}</h2>
              <p className="text-sm leading-relaxed text-muted">
                Connect this plugin for every agent.
              </p>
            </header>
            <ConnectFields
              plugin={plugin}
              busy={fields.busy}
              error={fields.error}
              onConnect={fields.onConnect}
              onCancel={() => setConnectOpen(false)}
            />
          </div>
        </Dialog>
      ) : null}

      <PluginCapabilityDialog
        name={capabilityName}
        plugin={plugin}
        mcp={composioMcp}
        open={capabilityOpen}
        onOpenChange={setCapabilityOpen}
      />

      <PluginExampleBotDialog
        open={examplePrompt !== null}
        agents={agents}
        onOpenChange={(open) => {
          if (!open) setExamplePrompt(null);
        }}
        onChoose={(agentId) => {
          if (examplePrompt === null) return;
          onStartExample(agentId, examplePrompt);
          setExamplePrompt(null);
        }}
      />

      <Inspector veil={false}>
        {selectedSkill ? (
          <div className="under-toolbar min-h-0 flex-1 overflow-y-auto px-4 pb-4 [--under-toolbar:4px]">
            <MarkdownReader
              key={`${plugin.id}:${selectedSkill.name}`}
              text={selectedSkill.instructions}
              label="Skill"
              layout="inspector"
              end={
                <ToolbarButton
                  icon={X}
                  label="Close skill preview"
                  onClick={() => {
                    setSelectedSkill(null);
                    useShellStore.getState().set({ inspectorOpen: false });
                  }}
                />
              }
            />
          </div>
        ) : null}
      </Inspector>
    </>
  );
}

function PluginCapabilityDialog({
  name,
  plugin,
  mcp,
  open,
  onOpenChange,
}: {
  name: string;
  plugin: PluginView;
  mcp: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const normalized = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      plugin.tools.filter(({ name: tool, description }) =>
        `${tool} ${description}`.toLowerCase().includes(normalized),
      ),
    [normalized, plugin.tools],
  );
  const groups = mcp
    ? [{ name: 'Meta-tools', tools: shown }]
    : [
        { name: 'Write', tools: shown.filter(({ readOnly }) => !readOnly) },
        { name: 'Read', tools: shown.filter(({ readOnly }) => readOnly) },
      ];
  const totalWrites = plugin.tools.filter(({ readOnly }) => !readOnly).length;
  const totalReads = plugin.tools.length - totalWrites;

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={name} size="page" animation="standard">
      <div className="grid gap-5 p-7">
        <header className="flex items-start gap-3 pr-8">
          <PluginMark id={plugin.id} size={24} large />
          <div className="grid min-w-0 gap-1">
            <h2 className="text-lg font-semibold tracking-tight">{name}</h2>
            <p className="text-sm leading-relaxed text-muted">{plugin.description}</p>
          </div>
        </header>
        <p className="text-[13px] text-muted">
          {mcp
            ? `${name} exposes ${plugin.tools.length} meta-tools.`
            : `${name} includes ${plugin.tools.length} tools (${totalWrites} write, ${totalReads} read).`}
        </p>
        <SearchField label="Search tools" value={query} autoFocus onChange={setQuery} />
        <div className="grid gap-3">
          {groups.map((group) =>
            group.tools.length > 0 ? (
              <details
                key={group.name}
                open={normalized.length > 0 ? true : undefined}
                className="overflow-hidden rounded-2xl border border-glass-edge bg-ink/5"
              >
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm marker:hidden [&::-webkit-details-marker]:hidden">
                  <span>
                    {group.name} <span className="text-muted">{group.tools.length}</span>
                  </span>
                  <ChevronRight
                    size={16}
                    aria-hidden="true"
                    className="text-muted transition-transform open:rotate-90"
                  />
                </summary>
                <ul className="grid grid-cols-1 divide-y divide-glass-edge border-t border-glass-edge">
                  {group.tools.map((tool) => (
                    <li key={tool.name} className="grid gap-0.5 px-4 py-3">
                      <span className="text-[13px] font-medium">{tool.name}</span>
                      <span className="text-xs leading-relaxed text-muted">{tool.description}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null,
          )}
          {shown.length === 0 ? (
            <p className="rounded-2xl border border-glass-edge px-4 py-6 text-center text-[13px] text-muted">
              No tools match “{query.trim()}”.
            </p>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
