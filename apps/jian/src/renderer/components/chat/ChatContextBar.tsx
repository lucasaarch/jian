import { Popover } from '@base-ui/react/popover';
import type { StreamConversationData } from '@jian/protocol';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen } from 'lucide-react';
import { useId, useState } from 'react';
import github from '../../assets/plugin-logos/github.svg?no-inline';
import { popupOption, popupSurface, popupTrigger } from '../ui/popup';
import { SearchField } from '../ui/SearchField';
import { Switch } from '../ui/Switch';

export type ChatSources = NonNullable<StreamConversationData['body']['sources']>;
export type ProjectRepository = { name: string; private: boolean };
const maxSources = 8;

export type RepositoryPicker = {
  items: readonly ProjectRepository[];
  pending?: boolean;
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
      {repositories.pending ? (
        <p role="status" className="px-2.5 py-2 text-muted">
          Loading repositories…
        </p>
      ) : null}
      {repositories.connected === false ? (
        <p className="px-2.5 py-2 text-muted">No GitHub plugin is connected to this gateway.</p>
      ) : null}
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
      {!items.length && !repositories.pending && !repositories.error && repositories.connected && (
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

function sourceNames(sources?: ChatSources) {
  return sources?.kind === 'repositories'
    ? sources.repositories
    : (sources?.folders.map((path) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path) ?? []);
}

export function ChatContextBar({
  saved,
  disabled,
  sources,
  onSources,
  onPickFolders,
  repositories,
  onRepositoryOpen,
}: {
  saved?: boolean;
  disabled?: boolean;
  sources?: ChatSources;
  onSources: (sources?: ChatSources) => void;
  onPickFolders?: () => Promise<string[] | null>;
  repositories: RepositoryPicker;
  onRepositoryOpen: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [repoOpen, setRepoOpen] = useState(false);
  const [folderPending, setFolderPending] = useState(false);
  const [folderError, setFolderError] = useState('');
  const names = sourceNames(sources);
  const label =
    names.length > 1
      ? `${names[0]} + ${names.length - 1}`
      : (names[0] ?? 'Add folders or repositories');
  const showRepositories = (shown: boolean) => {
    setRepoOpen(shown);
    onRepositoryOpen(shown);
  };
  const changeOpen = (shown: boolean) => {
    setOpen(shown);
    if (!shown) showRepositories(false);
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
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger
        className={`${popupTrigger} w-fit max-w-full`}
        aria-label={`Sources: ${label}`}
        disabled={disabled}
      >
        {sources?.kind === 'repositories' ? (
          <GitHubIcon />
        ) : (
          <Folder size={16} className="shrink-0 text-muted" aria-hidden="true" />
        )}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown size={13} className="shrink-0 text-muted" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" sideOffset={7} align="start" className="z-[60]">
          <Popover.Popup
            aria-label="Sources"
            className={`${popupSurface} max-h-[min(24rem,var(--available-height))] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-1.5`}
          >
            {saved ? (
              <div className="px-2.5 py-2">
                {names.length ? (
                  <ul className="grid gap-2">
                    {names.map((name, index) => (
                      <li
                        key={sources?.kind === 'folders' ? sources.folders[index] : name}
                        className="flex min-w-0 items-center gap-2"
                      >
                        {sources?.kind === 'repositories' ? (
                          <GitHubIcon />
                        ) : (
                          <Folder size={16} aria-hidden="true" />
                        )}
                        <span
                          className="truncate"
                          title={sources?.kind === 'folders' ? sources.folders[index] : name}
                        >
                          {name}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted">No folders or repositories linked.</p>
                )}
                <p className="pt-1 text-xs text-muted">Start a new chat to change its sources.</p>
              </div>
            ) : repoOpen ? (
              <RepositoryList
                repositories={repositories}
                selected={sources?.kind === 'repositories' ? sources.repositories : []}
                onBack={() => showRepositories(false)}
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
                <Row onClick={() => showRepositories(true)}>
                  <GitHubIcon />
                  <span className="flex-1">GitHub repositories</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </Row>
              </>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
