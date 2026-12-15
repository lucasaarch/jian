import { Popover } from '@base-ui/react/popover';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import github from '../../assets/plugin-logos/github.svg?no-inline';
import {
  type ChatSources,
  latestSourceChoices,
  type SourceChoice,
  sourceChoiceKey,
  sourceChoices,
} from '../../lib/chat/recent-sources';
import { ToolbarItem } from '../shell/slots';
import { popupOption, popupSurface, popupTrigger } from '../ui/popup';
import { SearchField } from '../ui/SearchField';
import { Switch } from '../ui/Switch';

export type { ChatSources } from '../../lib/chat/recent-sources';
export type ProjectRepository = { name: string; private: boolean };
const maxSources = 8;

export type RepositoryPicker = {
  items: readonly ProjectRepository[];
  fetchingMore?: boolean;
  connected?: boolean;
  incomplete?: boolean;
  error?: boolean;
  hasMore?: boolean;
  loadMore?: () => void;
  retry?: () => void;
};

function GitHubIcon() {
  return <img src={github} alt="" className="size-4 shrink-0 dark:invert" />;
}

function Row({
  children,
  checked,
  ...props
}: React.ComponentProps<'button'> & { checked?: boolean }) {
  return (
    <button
      type="button"
      className={`${popupOption} text-left hover:bg-glass-hover focus-visible:bg-glass-press disabled:opacity-50`}
      aria-pressed={checked}
      {...props}
    >
      {children}
      {checked ? (
        <Check size={14} aria-hidden="true" className="ml-auto shrink-0 text-muted" />
      ) : null}
    </button>
  );
}

function RepositoryList({
  repositories,
  selected,
  onBack,
  onSelect,
}: {
  repositories: RepositoryPicker;
  selected: readonly string[];
  onBack: () => void;
  onSelect: (repositories: string[]) => void;
}) {
  const multipleId = useId();
  const [search, setSearch] = useState('');
  const [multiple, setMultiple] = useState(selected.length > 1);
  const [draft, setDraft] = useState([...selected]);
  const items = repositories.items.filter(({ name }) =>
    name.toLowerCase().includes(search.toLowerCase().trim()),
  );
  return (
    <div className="grid min-w-0 gap-1">
      <Row onClick={onBack}>
        <ChevronLeft size={16} aria-hidden="true" />
        Sources
      </Row>
      <SearchField label="Search loaded repositories" value={search} onChange={setSearch} />
      <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-muted">
        <span id={multipleId}>Select multiple</span>
        <span className="sr-only" id={`${multipleId}-hint`}>
          Choose more than one repository, then select Done.
        </span>
        <Switch
          labelledBy={multipleId}
          describedBy={`${multipleId}-hint`}
          checked={multiple}
          onChange={setMultiple}
        />
      </div>
      {repositories.error || repositories.incomplete ? (
        <Row onClick={repositories.retry}>Could not load all repositories. Retry</Row>
      ) : null}
      {items.map((item) => {
        const checked = draft.some((name) => name.toLowerCase() === item.name.toLowerCase());
        return (
          <Row
            key={item.name}
            checked={checked}
            disabled={multiple && !checked && draft.length >= maxSources}
            onClick={() => {
              if (!multiple) onSelect([item.name]);
              else
                setDraft(
                  checked
                    ? draft.filter((name) => name.toLowerCase() !== item.name.toLowerCase())
                    : [...draft, item.name],
                );
            }}
          >
            <GitHubIcon />
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {item.private ? <span className="shrink-0 text-xs text-muted">Private</span> : null}
          </Row>
        );
      })}
      {!items.length && !repositories.error && repositories.connected && (
        <p className="px-2.5 py-2 text-muted">No matching repositories on the loaded pages.</p>
      )}
      {repositories.hasMore ? (
        <Row disabled={repositories.fetchingMore} onClick={repositories.loadMore}>
          {repositories.fetchingMore ? 'Loading…' : 'Load more repositories'}
        </Row>
      ) : null}
      {multiple ? (
        <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-glass-edge bg-floating px-2.5 py-1.5">
          <span className="text-xs text-muted">
            {draft.length} of {maxSources} selected
          </span>
          <button type="button" className={popupTrigger} onClick={() => onSelect(draft)}>
            Done
          </button>
        </div>
      ) : null}
    </div>
  );
}

function sourceName({ kind, value }: SourceChoice) {
  return kind === 'repositories' ? value : (value.split(/[\\/]/).filter(Boolean).at(-1) ?? value);
}

function sourceLabel(names: string[]) {
  return names.length > 1 ? `${names[0]} + ${names.length - 1}` : names[0];
}

function SourceIcon({ kind }: { kind?: ChatSources['kind'] }) {
  return kind === 'repositories' ? (
    <GitHubIcon />
  ) : (
    <Folder size={16} className="shrink-0 text-muted" aria-hidden="true" />
  );
}

export function ConversationToolbar({
  sources,
  children,
}: {
  sources?: ChatSources;
  children?: ReactNode;
}) {
  const names = sourceChoices(sources).map(sourceName);
  const label = sourceLabel(names);
  if (!label && !children) return null;
  return (
    <ToolbarItem placement="start">
      <div className="@container/conversation-toolbar flex w-full min-w-0 items-center gap-1">
        {label ? (
          <p className="mr-1 flex min-w-0 items-center gap-2 text-sm text-muted">
            <SourceIcon kind={sources?.kind} />
            <span aria-hidden="true" className="min-w-0 truncate">
              {label}
            </span>
            <span className="sr-only">Sources: {names.join(', ')}</span>
          </p>
        ) : null}
        {children}
      </div>
    </ToolbarItem>
  );
}

export function ChatContextBar({
  disabled,
  sources,
  onSources,
  onPickFolders,
  recentSources = [],
  repositories,
}: {
  disabled?: boolean;
  sources?: ChatSources;
  onSources: (sources?: ChatSources) => void;
  onPickFolders?: () => Promise<string[] | null>;
  recentSources?: readonly SourceChoice[];
  repositories: RepositoryPicker;
}) {
  const [open, setOpen] = useState(false);
  const [repoOpen, setRepoOpen] = useState(false);
  const [folderPending, setFolderPending] = useState(false);
  const [folderError, setFolderError] = useState('');
  const selected = sourceChoices(sources);
  const [firstSelected] = selected;
  const selectedKey = selected.length === 1 && firstSelected && sourceChoiceKey(firstSelected);
  const names = selected.map(sourceName);
  const githubAvailable = repositories.connected === true;
  const showingRepositories = repoOpen && githubAvailable;
  const availableRepositories = new Set(repositories.items.map(({ name }) => name.toLowerCase()));
  const recent = latestSourceChoices(
    recentSources.filter(({ kind, value }) =>
      kind === 'folders'
        ? Boolean(onPickFolders)
        : githubAvailable && availableRepositories.has(value.toLowerCase()),
    ),
  );
  const emptyLabel = githubAvailable
    ? onPickFolders
      ? 'Add folders or repositories'
      : 'Add repositories'
    : onPickFolders
      ? 'Add folders'
      : 'No sources';
  const label = sourceLabel(names) ?? emptyLabel;
  useEffect(() => {
    if (!githubAvailable) setRepoOpen(false);
  }, [githubAvailable]);
  const changeOpen = (shown: boolean) => {
    setOpen(shown);
    if (!shown) setRepoOpen(false);
  };
  const select = (value?: ChatSources) => {
    onSources(value);
    changeOpen(false);
  };
  const pickFolders = async () => {
    if (!onPickFolders || folderPending) return;
    setFolderError('');
    setFolderPending(true);
    try {
      const picked = await onPickFolders();
      const folders = [...new Set(picked ?? [])];
      if (folders.length > maxSources) setFolderError(`Choose up to ${maxSources} folders.`);
      else if (folders.length) select({ kind: 'folders', folders });
    } catch {
      setFolderError('Could not open the folder picker.');
    } finally {
      setFolderPending(false);
    }
  };

  return (
    <Popover.Root open={open && !disabled} onOpenChange={changeOpen}>
      <Popover.Trigger
        className={`${popupTrigger} max-h-7 w-fit max-w-full`}
        aria-label={`Sources: ${label}`}
        disabled={disabled}
      >
        <SourceIcon kind={sources?.kind} />
        <span className="min-w-0 truncate">{label}</span>
        {!disabled && <ChevronDown size={13} className="shrink-0 text-muted" aria-hidden="true" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" sideOffset={7} align="start" className="z-60">
          <Popover.Popup
            aria-label="Sources"
            className={`${popupSurface} ${showingRepositories ? 'w-80' : 'w-max'} max-h-[min(24rem,var(--available-height))] min-w-[min(200px,var(--available-width))] max-w-[min(20rem,var(--available-width))] overflow-y-auto p-1.5`}
          >
            {showingRepositories ? (
              <RepositoryList
                repositories={repositories}
                selected={sources?.kind === 'repositories' ? sources.repositories : []}
                onBack={() => setRepoOpen(false)}
                onSelect={(values) =>
                  select(values.length ? { kind: 'repositories', repositories: values } : undefined)
                }
              />
            ) : (
              <>
                <Row checked={!sources} onClick={() => select()}>
                  <Folder size={16} className="text-muted" aria-hidden="true" />
                  No sources
                </Row>
                <Row disabled={!onPickFolders || folderPending} onClick={() => void pickFolders()}>
                  <FolderOpen size={16} className="text-muted" aria-hidden="true" />
                  {folderPending ? 'Choosing folders…' : 'Choose folders…'}
                </Row>
                {!onPickFolders ? (
                  <p className="px-2.5 py-1 text-xs text-muted">
                    Folders are available on this device.
                  </p>
                ) : null}
                {folderError ? (
                  <p role="alert" className="px-2.5 py-1 text-xs text-muted">
                    {folderError}
                  </p>
                ) : null}
                {recent.length ? (
                  <>
                    <hr className="mx-2 my-1 border-glass-edge" />
                    <fieldset className="min-w-0">
                      <legend className="px-2.5 py-1 text-xs font-medium text-muted">
                        Recents
                      </legend>
                      {recent.map((choice) => {
                        const key = sourceChoiceKey(choice);
                        const { kind, value } = choice;
                        return (
                          <Row
                            key={key}
                            title={value}
                            checked={selectedKey === key}
                            onClick={() =>
                              select(
                                kind === 'folders'
                                  ? { kind, folders: [value] }
                                  : { kind, repositories: [value] },
                              )
                            }
                          >
                            {kind === 'folders' ? (
                              <Folder
                                size={16}
                                className="shrink-0 text-muted"
                                aria-hidden="true"
                              />
                            ) : (
                              <GitHubIcon />
                            )}
                            <span className="min-w-0 truncate">{sourceName(choice)}</span>
                          </Row>
                        );
                      })}
                    </fieldset>
                  </>
                ) : null}
                {githubAvailable ? (
                  <Row onClick={() => setRepoOpen(true)}>
                    <GitHubIcon />
                    <span className="flex-1">GitHub repositories</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </Row>
                ) : null}
              </>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
