import type {
  AgentSummary,
  MarketplaceView,
  PluginPreview,
  ServerAuthChoice,
} from '@jian/protocol';
import { BookOpen, ChevronRight, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { webAddress } from '../../platform/openExternalUrl';
import { useShellStore } from '../../stores/shellStore';
import { Button } from '../Button';
import { GroupedRow, GroupedRows } from '../GroupedRows';
import { InputField } from '../InputField';
import { MarkdownReader } from '../MarkdownReader';
import { Page } from '../Page';
import { Inspector, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ToolbarButton';
import {
  type MarketplaceSkill,
  marketplaceSkillForEntry,
  setMarketplaceSkillForEntry,
} from './marketplaceSkillSelection';
import { PluginExampleBotDialog } from './PluginExampleBotDialog';
import { PluginExamples } from './PluginExamples';
import { type PluginInformationRow, PluginInformationSection } from './PluginInformationSection';
import { PluginMark } from './PluginMark';
import { PluginOriginBadge } from './PluginOriginBadge';
import { marketplacePluginDataNotice } from './pluginDetails';

type Values = Record<string, Record<string, string>>;
const SKILLS_PAGE_SIZE = 25;

function authMethod(server: PluginPreview['bundle']['servers'][number]) {
  switch (server.auth.type) {
    case 'none':
      return 'None';
    case 'apiKey':
      return `API key · ${server.auth.scheme}`;
    case 'oauth':
      return 'OAuth';
    case 'mixed':
      return `API key or OAuth · ${server.auth.scheme}`;
  }
}

function repositoryUrl(repo: string) {
  return `https://github.com/${repo}`;
}

function skillDetails(skill: MarketplaceSkill) {
  const skillFile = skill.files.find(
    (file) => file.path.split('/').at(-1)?.toLowerCase() === 'skill.md',
  );
  const text = skillFile?.text ?? '';
  const match = text.match(/^(?:\uFEFF)?---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  const frontmatter = match?.[1] ?? '';
  const fields: Record<string, string> = {};
  let current = '';
  for (const line of frontmatter.split(/\r?\n/)) {
    const field = line.match(/^([\w-]+):\s*(.*)$/);
    if (field) {
      current = field[1].toLowerCase();
      fields[current] = field[2];
    } else if (current === 'description' && /^\s+/.test(line)) {
      fields.description += ` ${line.trim()}`;
    }
  }
  const unquote = (value: string) => value.replace(/^(?:['"])(.*)(?:['"])$/, '$1').trim();
  const title = unquote(fields.name ?? skill.name)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  const description = unquote(fields.description ?? '') || 'No description';
  const instructions = match ? text.slice(match[0].length).trimStart() : text;
  return {
    title,
    description,
    instructions,
  };
}

export function MarketplacePluginPage({
  marketplace,
  pluginName,
  navigationEntryKey,
  icon,
  category,
  preview,
  loading,
  previewError,
  installError,
  installing,
  installReady,
  values,
  authChoices,
  onChangeValue,
  onChangeAuth,
  onInstall,
  download,
  onRetry,
  onReload,
  onBack,
  onBackMarketplace,
  agents = [],
  onStartExample,
}: {
  marketplace?: Pick<MarketplaceView, 'displayName' | 'name' | 'repo'>;
  pluginName: string;
  navigationEntryKey?: number;
  icon?: string | null;
  category?: string | null;
  preview?: Pick<
    PluginPreview,
    'entry' | 'sourceRepo' | 'sourceCommit' | 'bundle' | 'installId'
  > & {
    marketplaceId: string | null;
  };
  loading: boolean;
  previewError: unknown;
  installError: unknown;
  installing: boolean;
  installReady: boolean;
  values: Values;
  authChoices: Record<string, ServerAuthChoice>;
  onChangeValue: (server: string, field: string, value: string) => void;
  onChangeAuth: (server: string, choice: ServerAuthChoice) => void;
  onInstall: (hash: string) => void;
  download?: { busy: boolean; start: () => void };
  onRetry: () => void;
  onReload: () => void;
  onBack?: () => void;
  onBackMarketplace?: () => void;
  agents?: AgentSummary[];
  onStartExample?: (agentId: string, prompt: string) => void;
}) {
  const display = preview?.bundle.display;
  const title = display?.displayName ?? preview?.bundle.name ?? pluginName;
  const description = display?.description?.trim() || 'No description';
  const author = display?.author ?? marketplace?.displayName ?? marketplace?.name ?? 'Marketplace';
  const installed = Boolean(preview?.installId);
  const homepage = display?.homepage ? webAddress(display.homepage) : null;
  const [examplePrompt, setExamplePrompt] = useState<string | null>(null);
  const [selectedSkill, setSelectedSkill] = useState<MarketplaceSkill | null>(() =>
    marketplaceSkillForEntry(navigationEntryKey),
  );
  const [skillPage, setSkillPage] = useState({ key: '', visible: SKILLS_PAGE_SIZE });
  const skillPageKey = preview
    ? `${preview.marketplaceId}:${preview.entry}:${preview.sourceCommit}`
    : '';
  const visibleSkillCount = skillPage.key === skillPageKey ? skillPage.visible : SKILLS_PAGE_SIZE;

  useEffect(() => {
    if (!preview || navigationEntryKey === undefined) return;
    const saved = marketplaceSkillForEntry(navigationEntryKey);
    if (!saved) return;
    const refreshed = preview.bundle.skills.find(({ name }) => name === saved.name);
    if (refreshed) {
      setMarketplaceSkillForEntry(navigationEntryKey, refreshed);
      setSelectedSkill(refreshed);
    } else {
      setMarketplaceSkillForEntry(navigationEntryKey, null);
      setSelectedSkill(null);
      useShellStore.getState().set({ inspectorOpen: false });
    }
  }, [navigationEntryKey, preview]);

  const infoRows: PluginInformationRow[] = [
    ...(category ? [{ label: 'Category', value: category }] : []),
    ...(display?.author ? [{ label: 'Developer', value: display.author }] : []),
    ...(display?.version ? [{ label: 'Version', value: display.version }] : []),
    ...(preview
      ? [
          {
            label: 'Repository',
            value: preview.sourceRepo,
            href: `${repositoryUrl(preview.sourceRepo)}/tree/${preview.sourceCommit}`,
          },
        ]
      : []),
    ...(marketplace
      ? [
          {
            label: 'Marketplace',
            value: marketplace.repo,
            href: repositoryUrl(marketplace.repo),
          },
        ]
      : []),
    ...(homepage ? [{ label: 'Website', value: homepage, href: homepage }] : []),
  ];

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
          {onBackMarketplace ? (
            <button
              type="button"
              onClick={onBackMarketplace}
              className="truncate text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              {marketplace?.displayName ?? marketplace?.name ?? 'Marketplace'}
            </button>
          ) : (
            <span className="truncate text-muted">
              {marketplace?.displayName ?? marketplace?.name ?? 'Marketplace'}
            </span>
          )}
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span aria-current="page" className="truncate text-ink">
            {title}
          </span>
        </nav>
      </ToolbarItem>

      <Page
        title={title}
        leading={<PluginMark id={pluginName} size={34} large iconUrl={icon} category={category} />}
        badge={<PluginOriginBadge origin="marketplace" />}
        byline={
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">By {author}</span>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 truncate">{description}</span>
          </span>
        }
        titleActions={
          installed && download ? (
            <Button type="button" disabled={download.busy} onClick={download.start}>
              {download.busy ? 'Downloading…' : 'Download to this machine'}
            </Button>
          ) : preview ? (
            <Button
              type="button"
              variant="primary"
              disabled={!preview.bundle.installable || !installReady || installing || installed}
              onClick={() => onInstall(preview.bundle.hash)}
            >
              {installed ? 'Installed' : installing ? 'Installing…' : 'Install plugin'}
            </Button>
          ) : null
        }
      >
        {loading && !preview ? <MarketplacePluginSkeleton /> : null}
        {previewError ? (
          <div className="grid gap-2">
            <p role="alert" className="text-sm text-bad">
              {messageOf(previewError)}
            </p>
            <Button type="button" size="sm" onClick={onRetry}>
              Retry
            </Button>
          </div>
        ) : null}
        {installError ? (
          <div className="grid gap-2">
            <p role="alert" className="text-sm text-bad">
              {messageOf(installError)}
            </p>
            {(installError as { status?: number }).status === 409 ? (
              <Button type="button" size="sm" onClick={onReload}>
                Reload plugin details
              </Button>
            ) : null}
          </div>
        ) : null}
        {preview ? (
          <div className="grid gap-8">
            <PluginExamples
              pluginId="marketplace"
              pluginName={title}
              iconUrl={icon}
              category={category}
              examples={display?.examples ?? []}
              onChoose={setExamplePrompt}
            />

            {preview.bundle.skills.length > 0 ? (
              <section aria-label="Skills" className="grid min-w-0 gap-2">
                <h2 className="text-sm font-medium">
                  Skills <span className="text-muted">({preview.bundle.skills.length})</span>
                </h2>
                <GroupedRows as="ul">
                  {preview.bundle.skills.slice(0, visibleSkillCount).map((skill) => {
                    const details = skillDetails(skill);
                    return (
                      <li key={skill.name}>
                        <GroupedRow
                          as="button"
                          type="button"
                          interactive
                          className="w-full"
                          onClick={() => {
                            setSelectedSkill(skill);
                            setMarketplaceSkillForEntry(navigationEntryKey, skill);
                            useShellStore.getState().set({ inspectorOpen: true });
                          }}
                        >
                          <BookOpen size={18} strokeWidth={1.6} aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">
                              {details.title}
                            </span>
                            <span className="block truncate text-xs text-muted">
                              {details.description}
                            </span>
                          </span>
                          <ChevronRight size={16} aria-hidden="true" className="text-muted" />
                        </GroupedRow>
                      </li>
                    );
                  })}
                </GroupedRows>
                {visibleSkillCount < preview.bundle.skills.length ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="justify-self-start"
                    onClick={() =>
                      setSkillPage({
                        key: skillPageKey,
                        visible: Math.min(
                          visibleSkillCount + SKILLS_PAGE_SIZE,
                          preview.bundle.skills.length,
                        ),
                      })
                    }
                  >
                    View{' '}
                    {Math.min(SKILLS_PAGE_SIZE, preview.bundle.skills.length - visibleSkillCount)}{' '}
                    more skills
                  </Button>
                ) : null}
              </section>
            ) : null}

            {preview.bundle.servers.length > 0 ? (
              <section aria-label="MCPs" className="grid min-w-0 gap-2">
                <h2 className="text-sm font-medium">
                  MCPs <span className="text-muted">({preview.bundle.servers.length})</span>
                </h2>
                <GroupedRows>
                  {preview.bundle.servers.map((server) => (
                    <section key={server.name} className="grid min-w-0 gap-4 px-5 py-4">
                      <div className="grid min-w-0 gap-1">
                        <h3 className="text-sm font-medium">{server.name}</h3>
                        <code className="break-all text-xs text-muted">{server.url}</code>
                      </div>
                      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-1 text-sm">
                        <dt className="text-muted">Authentication</dt>
                        <dd className="text-ink">{authMethod(server)}</dd>
                        {server.headers.length > 0 ? (
                          <>
                            <dt className="text-muted">Headers</dt>
                            <dd className="min-w-0 text-ink">
                              {server.headers
                                .map(([name, value]) => `${name}: ${value}`)
                                .join(', ')}
                            </dd>
                          </>
                        ) : null}
                      </dl>
                      {server.auth.type === 'mixed' ? (
                        <fieldset className="flex flex-wrap gap-2">
                          <legend className="mb-2 text-xs text-muted">
                            Choose authentication for installation
                          </legend>
                          {(['apiKey', 'oauth'] as const).map((choice) => (
                            <Button
                              key={choice}
                              type="button"
                              size="sm"
                              variant={
                                (authChoices[server.name] ?? 'oauth') === choice
                                  ? 'primary'
                                  : 'outline'
                              }
                              aria-pressed={(authChoices[server.name] ?? 'oauth') === choice}
                              onClick={() => onChangeAuth(server.name, choice)}
                            >
                              {choice === 'apiKey' ? 'Use API key' : 'Sign in with OAuth'}
                            </Button>
                          ))}
                        </fieldset>
                      ) : null}
                      {server.fields.length > 0 ? (
                        <div className="grid gap-3">
                          {server.fields.map((field) =>
                            (server.auth.type === 'oauth' ||
                              (server.auth.type === 'mixed' &&
                                (authChoices[server.name] ?? 'oauth') === 'oauth')) &&
                            field.key === 'api_key' ? null : (
                              <InputField
                                key={field.key}
                                label={field.label}
                                type={field.secret ? 'password' : 'text'}
                                required={!field.default?.trim()}
                                value={values[server.name]?.[field.key] ?? field.default ?? ''}
                                hint={
                                  field.secret ? 'Stored securely after installation.' : undefined
                                }
                                onChange={(event) =>
                                  onChangeValue(server.name, field.key, event.target.value)
                                }
                              />
                            ),
                          )}
                        </div>
                      ) : null}
                    </section>
                  ))}
                </GroupedRows>
              </section>
            ) : null}

            {preview.bundle.unsupported.length > 0 ? (
              <section aria-label="Not available in Jian" className="grid gap-2">
                <h2 className="text-sm font-medium">Not available in Jian</h2>
                <GroupedRows>
                  {preview.bundle.unsupported.map((item) => (
                    <div key={`${item.kind}:${item.name}`} className="grid gap-1 px-5 py-3">
                      <p className="text-sm font-medium">
                        {item.name} <span className="text-muted">· {item.kind}</span>
                      </p>
                      <p className="text-sm text-muted">{item.reason}</p>
                    </div>
                  ))}
                </GroupedRows>
              </section>
            ) : null}

            <PluginInformationSection rows={infoRows} notice={marketplacePluginDataNotice} />
          </div>
        ) : null}
      </Page>
      <PluginExampleBotDialog
        open={examplePrompt !== null}
        agents={agents}
        onOpenChange={(open) => {
          if (!open) setExamplePrompt(null);
        }}
        onChoose={(agentId) => {
          if (examplePrompt === null) return;
          onStartExample?.(agentId, examplePrompt);
          setExamplePrompt(null);
        }}
      />
      <MarketplaceSkillInspector
        skill={selectedSkill}
        onClose={() => {
          setSelectedSkill(null);
          setMarketplaceSkillForEntry(navigationEntryKey, null);
          useShellStore.getState().set({ inspectorOpen: false });
        }}
      />
    </>
  );
}

function MarketplacePluginSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading plugin details"
      aria-busy="true"
      className="grid gap-8 motion-safe:animate-pulse"
    >
      <span className="sr-only">Loading plugin details…</span>
      {[0, 1].map((section) => (
        <section key={section} aria-hidden="true" className="grid gap-3">
          <div className="h-4 w-24 rounded bg-glass-press" />
          <div className="grid overflow-hidden rounded-3xl border border-glass-edge bg-surface">
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                className="flex min-h-16 items-center gap-4 border-b border-glass-edge px-5 last:border-b-0"
              >
                <div className="size-8 shrink-0 rounded-lg bg-glass-press" />
                <div className="grid min-w-0 flex-1 gap-2">
                  <div className="h-3 w-1/4 rounded bg-glass-press" />
                  <div className="h-3 w-3/4 rounded bg-glass-press" />
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function MarketplaceSkillInspector({
  skill,
  onClose,
}: {
  skill: MarketplaceSkill | null;
  onClose: () => void;
}) {
  if (!skill) return <Inspector veil>{null}</Inspector>;
  const { instructions } = skillDetails(skill);
  const close = <ToolbarButton icon={X} label="Close skill preview" onClick={onClose} />;
  return (
    <Inspector veil>
      <div
        key={skill.name}
        className="under-toolbar min-h-0 flex-1 overflow-y-auto px-4 pb-4 [--under-toolbar:4px]"
      >
        {instructions ? (
          <MarkdownReader text={instructions} label="Skill" layout="inspector" end={close} />
        ) : (
          <>
            <ToolbarItem placement="end">{close}</ToolbarItem>
            <p className="text-sm text-muted">No preview is available for this skill.</p>
          </>
        )}
      </div>
    </Inspector>
  );
}
