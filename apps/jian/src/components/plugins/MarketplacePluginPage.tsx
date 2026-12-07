import type { MarketplaceView, PluginPreview, ServerAuthChoice } from '@jian/protocol';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CaseSensitive,
  ChevronRight,
  ListTree,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { webAddress } from '../../platform/openExternalUrl';
import { useShellStore } from '../../stores/shellStore';
import { Button } from '../Button';
import { Markdown } from '../chat/Markdown';
import { GroupedRow, GroupedRows } from '../GroupedRows';
import { InputField } from '../InputField';
import { Page } from '../Page';
import { popupOption, popupSurface } from '../popup';
import { Inspector, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ToolbarButton';
import {
  type MarketplaceSkill,
  marketplaceSkillForEntry,
  setMarketplaceSkillForEntry,
} from './marketplaceSkillSelection';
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
}: {
  marketplace?: MarketplaceView;
  pluginName: string;
  navigationEntryKey?: number;
  icon?: string | null;
  category?: string | null;
  preview?: PluginPreview;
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
}) {
  const display = preview?.bundle.display;
  const title = display?.displayName ?? preview?.bundle.name ?? pluginName;
  const description = display?.description?.trim() || 'No description';
  const author = display?.author ?? marketplace?.displayName ?? marketplace?.name ?? 'Marketplace';
  const installed = Boolean(preview?.installId);
  const homepage = display?.homepage ? webAddress(display.homepage) : null;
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
          <button
            type="button"
            onClick={onBackMarketplace}
            className="truncate text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            {marketplace?.displayName ?? marketplace?.name ?? 'Marketplace'}
          </button>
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
  const details = skill ? skillDetails(skill) : null;
  const skillName = skill?.name;
  const markdownContainer = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<{ title: string; depth: number; key: string }[]>([]);
  const [panel, setPanel] = useState<'contents' | null>(null);
  const [search, setSearch] = useState({ query: '', caseSensitive: false });
  const [matchCount, setMatchCount] = useState(0);
  const [activeMatch, setActiveMatch] = useState(0);

  useLayoutEffect(() => {
    if (!skillName) return;
    const container = markdownContainer.current;
    container?.scrollTo({ top: 0 });
    setPanel(null);
    setSearch({ query: '', caseSensitive: false });
    setMatchCount(0);
    setActiveMatch(0);
    const found = Array.from(container?.querySelectorAll<HTMLElement>('h3, h4, h5, h6') ?? []);
    const occurrences = new Map<string, number>();
    setHeadings(
      found.map((heading) => {
        const title = heading.textContent?.trim() ?? '';
        const depth = Number(heading.tagName.slice(1)) - 2;
        const signature = `${depth}-${title}`;
        const occurrence = occurrences.get(signature) ?? 0;
        occurrences.set(signature, occurrence + 1);
        return { title, depth, key: `${signature}-${occurrence}` };
      }),
    );
  }, [skillName]);

  useLayoutEffect(() => {
    const container = markdownContainer.current;
    const matches = container?.querySelectorAll<HTMLElement>('[data-search-match]') ?? [];
    setMatchCount(matches.length);
    if (!matches.length) {
      setActiveMatch(0);
      return;
    }
    const next = Math.min(activeMatch, matches.length - 1);
    setActiveMatch(next);
    if (container && search.query.trim()) {
      const top = matches[next].getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollTo({ top: container.scrollTop + top - 64, behavior: 'smooth' });
    }
  }, [activeMatch, search]);

  const scrollToHeading = (at: number) => {
    const container = markdownContainer.current;
    const heading = container?.querySelectorAll<HTMLElement>('h3, h4, h5, h6')[at];
    if (!container || !heading) return;
    const top = heading.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTo({ top: container.scrollTop + top - 64, behavior: 'smooth' });
    setPanel(null);
  };

  const goToMatch = (at: number) => {
    const container = markdownContainer.current;
    const match = container?.querySelector<HTMLElement>(`[data-search-match="${at}"]`);
    if (!container || !match) return;
    setActiveMatch(at);
    const top = match.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTo({ top: container.scrollTop + top - 64, behavior: 'smooth' });
  };

  const stepMatch = (direction: -1 | 1) => {
    if (!matchCount) return;
    goToMatch((activeMatch + direction + matchCount) % matchCount);
  };

  return (
    <Inspector veil>
      {details ? (
        <>
          <ToolbarItem placement="start">
            <div className="relative flex w-full min-w-0 items-center gap-1">
              <ToolbarButton
                icon={ListTree}
                label="Skill contents"
                expanded={panel === 'contents'}
                disabled={headings.length === 0}
                onClick={() => setPanel(panel === 'contents' ? null : 'contents')}
              />
              <span
                aria-hidden="true"
                className="grid size-7 shrink-0 cursor-default place-items-center text-muted"
              >
                <Search size={16} strokeWidth={1.5} />
              </span>
              <input
                type="text"
                aria-label="Search skill"
                placeholder="Search in skill"
                value={search.query}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setActiveMatch(0);
                    setSearch((value) => ({ ...value, query: '' }));
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    stepMatch(event.shiftKey ? -1 : 1);
                  }
                }}
                onChange={(event) => {
                  setActiveMatch(0);
                  setSearch((value) => ({ ...value, query: event.target.value }));
                }}
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
              />
              {panel === 'contents' ? (
                <nav
                  aria-label="Skill contents"
                  className={`${popupSurface} absolute top-full left-0 z-20 mt-1.5 w-68 max-w-[calc(100vw-2rem)]`}
                >
                  <div className="border-b border-glass-edge px-3.5 py-2 text-xs font-medium text-muted">
                    Contents
                  </div>
                  <ul className="max-h-[min(65dvh,22rem)] overflow-y-auto overscroll-contain p-1.5">
                    {headings.map((heading, at) => (
                      <li
                        key={heading.key}
                        className={
                          heading.depth > 1 ? 'ml-2.5 border-l border-glass-edge pl-1.5' : ''
                        }
                      >
                        <button
                          type="button"
                          className={`${popupOption} text-left leading-snug transition-colors hover:bg-glass-hover hover:text-ink focus-visible:bg-glass-press focus-visible:text-ink ${heading.depth === 1 ? 'font-medium' : 'text-muted'}`}
                          style={{
                            paddingInlineStart: `${10 + Math.max(0, heading.depth - 2) * 10}px`,
                          }}
                          onClick={() => scrollToHeading(at)}
                        >
                          <span className="min-w-0 wrap-anywhere">{heading.title}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </nav>
              ) : null}
            </div>
          </ToolbarItem>
          <ToolbarItem placement="end">
            <div className="flex shrink-0 items-center gap-1">
              {search.query ? (
                <span
                  aria-live="polite"
                  className="min-w-8 text-center text-xs tabular-nums text-muted"
                >
                  {matchCount ? `${activeMatch + 1}/${matchCount}` : '0/0'}
                </span>
              ) : null}
              <ToolbarButton
                icon={ArrowUp}
                label="Previous match"
                disabled={!matchCount}
                onClick={() => stepMatch(-1)}
              />
              <ToolbarButton
                icon={ArrowDown}
                label="Next match"
                disabled={!matchCount}
                onClick={() => stepMatch(1)}
              />
              <ToolbarButton
                icon={CaseSensitive}
                label="Match case"
                pressed={search.caseSensitive}
                onClick={() => {
                  setActiveMatch(0);
                  setSearch((value) => ({ ...value, caseSensitive: !value.caseSensitive }));
                }}
              />
              <ToolbarButton icon={X} label="Close skill preview" onClick={onClose} />
            </div>
          </ToolbarItem>
          <div
            ref={markdownContainer}
            className="under-toolbar min-h-0 flex-1 overflow-y-auto px-4 pb-4 [--under-toolbar:4px]"
          >
            {details.instructions ? (
              <Markdown
                text={details.instructions}
                wrapped
                compact
                searchQuery={search.query}
                searchCaseSensitive={search.caseSensitive}
                activeSearchMatch={activeMatch}
              />
            ) : (
              <p className="text-sm text-muted">No preview is available for this skill.</p>
            )}
          </div>
        </>
      ) : null}
    </Inspector>
  );
}
