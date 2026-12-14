import { Popover } from '@base-ui/react/popover';
import type { StreamConversationData } from '@jian/protocol';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderOpen,
  Laptop,
  Server,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import github from '../../assets/plugin-logos/github.svg?no-inline';
import { popupOption, popupSurface, popupTrigger } from '../ui/popup';
import { SearchField } from '../ui/SearchField';

export type ChatProject = NonNullable<StreamConversationData['body']['project']>;
export type ProjectRepository = { name: string; private: boolean };

export type ChatGateway = {
  id: string;
  name: string;
  local: boolean;
  available: boolean;
  agents: ReadonlyArray<{ id: string; name: string }>;
};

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

const rowClass = `${popupOption} text-left hover:bg-glass-hover focus-visible:bg-glass-press disabled:opacity-50`;

function SelectRow({
  children,
  checked,
  ...props
}: React.ComponentProps<'button'> & { checked?: boolean }) {
  return (
    <button type="button" className={rowClass} aria-pressed={checked} {...props}>
      {children}
      {checked ? (
        <Check size={14} aria-hidden="true" className="ml-auto shrink-0 text-muted" />
      ) : null}
    </button>
  );
}

function ContextPopover({
  label,
  value,
  mark,
  open,
  onOpenChange,
  disabled,
  children,
}: {
  label: string;
  value: string;
  mark: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        className={`${popupTrigger} max-w-48 disabled:opacity-50`}
        aria-label={`${label}: ${value}`}
        disabled={disabled}
      >
        {mark}
        <span className="min-w-0 truncate">{value}</span>
        <ChevronDown size={13} className="shrink-0 text-muted" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={7} align="start" className="z-[60]">
          <Popover.Popup
            aria-label={label}
            className={`${popupSurface} max-h-[min(24rem,var(--available-height))] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto p-1.5`}
          >
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const labelOfProject = (project?: ChatProject) =>
  project?.kind === 'github'
    ? project.repository
    : (project?.path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'No project');

const GateIcon = ({ local }: { local?: boolean }) =>
  local ? (
    <Laptop size={15} className="shrink-0 text-muted" aria-hidden="true" />
  ) : (
    <Server size={15} className="shrink-0 text-muted" aria-hidden="true" />
  );

function RepositoryList({
  repositories,
  onBack,
  onSelect,
}: {
  repositories: RepositoryPicker;
  onBack: () => void;
  onSelect: (repository: ProjectRepository) => void;
}) {
  const [search, setSearch] = useState('');
  const items = repositories.items.filter(({ name }) =>
    name.toLowerCase().includes(search.toLowerCase().trim()),
  );
  return (
    <>
      <SelectRow onClick={onBack}>
        <ChevronLeft size={14} aria-hidden="true" />
        Project sources
      </SelectRow>
      <div className="px-1.5 pb-1 pt-1.5">
        <SearchField label="Search loaded repositories" value={search} onChange={setSearch} />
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
        <SelectRow onClick={repositories.retry}>Could not load all repositories. Retry</SelectRow>
      ) : null}
      {items.map((item) => (
        <SelectRow key={item.name} onClick={() => onSelect(item)}>
          <span className="min-w-0 flex-1 truncate">{item.name}</span>
          {item.private ? <span className="shrink-0 text-xs text-muted">Private</span> : null}
        </SelectRow>
      ))}
      {!items.length && !repositories.pending && !repositories.error && repositories.connected && (
        <p className="px-2.5 py-2 text-muted">No matching repositories on the loaded pages.</p>
      )}
      {repositories.hasMore ? (
        <SelectRow disabled={repositories.fetchingMore} onClick={repositories.loadMore}>
          {repositories.fetchingMore ? 'Loading…' : 'Load more repositories'}
        </SelectRow>
      ) : null}
    </>
  );
}

export function ChatContextBar({
  gatewayId,
  gateways,
  saved,
  disabled,
  onGateway,
  gatewayLocked,
  project,
  onProject,
  onPickFolder,
  repositories,
  onRepositoryOpen,
}: {
  gatewayId: string;
  gateways: readonly ChatGateway[];
  saved?: boolean;
  disabled?: boolean;
  gatewayLocked?: boolean;
  onGateway: (gatewayId: string, agentId: string) => void;
  project?: ChatProject;
  onProject: (project?: ChatProject) => void;
  onPickFolder?: () => Promise<string | null>;
  repositories: RepositoryPicker;
  onRepositoryOpen: (open: boolean) => void;
}) {
  const gateway = gateways.find(({ id }) => id === gatewayId);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [repoOpen, setRepoOpen] = useState(false);
  const [gatewayOpen, setGatewayOpen] = useState(false);
  const [folderPending, setFolderPending] = useState(false);
  const [folderError, setFolderError] = useState(false);
  const showRepositories = (open: boolean) => {
    setRepoOpen(open);
    onRepositoryOpen(open);
  };
  const toggleProject = (open: boolean) => {
    setPickerOpen(open);
    if (!open) showRepositories(false);
  };
  const selectProject = (next?: ChatProject) => {
    onProject(next);
    toggleProject(false);
  };
  const selectFolder = async () => {
    if (!onPickFolder || folderPending) return;
    setFolderError(false);
    setFolderPending(true);
    try {
      const path = await onPickFolder();
      if (path) selectProject({ kind: 'folder', path });
    } catch {
      setFolderError(true);
    } finally {
      setFolderPending(false);
    }
  };

  return (
    <section className="flex min-w-0 items-center gap-1" aria-label="Chat context">
      <ContextPopover
        label="Gateway"
        value={gateway?.name ?? 'Gateway'}
        mark={<GateIcon local={gateway?.local} />}
        open={gatewayOpen}
        onOpenChange={setGatewayOpen}
        disabled={disabled || folderPending}
      >
        <p className="px-2.5 pb-1 pt-1.5 text-xs text-muted">
          {gatewayLocked
            ? 'Remove attachments before switching gateways'
            : saved
              ? 'Start a new chat on another gateway'
              : 'Choose where this chat runs'}
        </p>
        {gateways.map((item) => (
          <fieldset key={item.id} className="min-w-0">
            <legend className="sr-only">{item.name}</legend>
            {item.id === gatewayId ? (
              <SelectRow checked onClick={() => setGatewayOpen(false)}>
                <GateIcon local={item.local} />
                <span className="min-w-0 truncate">{item.name}</span>
              </SelectRow>
            ) : (
              <>
                <div className="flex min-w-0 items-center gap-2 px-2.5 py-1 text-muted">
                  <GateIcon local={item.local} />
                  <span className="truncate">{item.name}</span>
                </div>
                {item.available && item.agents.length ? (
                  item.agents.map((agent) => (
                    <SelectRow
                      key={agent.id}
                      disabled={gatewayLocked}
                      onClick={() => {
                        setGatewayOpen(false);
                        onGateway(item.id, agent.id);
                      }}
                    >
                      <span className="min-w-0 truncate ps-6">{agent.name}</span>
                    </SelectRow>
                  ))
                ) : (
                  <p className="px-2.5 py-1 ps-9 text-xs text-muted">
                    {item.available ? 'No agents' : 'Unavailable'}
                  </p>
                )}
              </>
            )}
          </fieldset>
        ))}
      </ContextPopover>
      <ContextPopover
        label="Project"
        value={labelOfProject(project)}
        mark={
          project?.kind === 'github' ? (
            <GitHubIcon />
          ) : (
            <Folder size={15} className="shrink-0 text-muted" aria-hidden="true" />
          )
        }
        open={pickerOpen}
        onOpenChange={toggleProject}
        disabled={disabled && !folderPending}
      >
        {saved ? (
          <p className="px-2.5 py-2 text-muted">
            This project belongs to the chat. Start a new chat to choose another project.
          </p>
        ) : repoOpen ? (
          <RepositoryList
            repositories={repositories}
            onBack={() => showRepositories(false)}
            onSelect={({ name }) => selectProject({ kind: 'github', repository: name })}
          />
        ) : (
          <>
            <SelectRow checked={!project} onClick={() => selectProject()}>
              <Folder size={15} className="text-muted" aria-hidden="true" />
              No project
            </SelectRow>
            <SelectRow
              disabled={!onPickFolder || folderPending}
              onClick={() => void selectFolder()}
            >
              <FolderOpen size={15} className="text-muted" aria-hidden="true" />
              {folderPending ? 'Choosing a folder…' : 'Choose a folder…'}
            </SelectRow>
            {!onPickFolder ? (
              <p className="px-2.5 py-1 text-xs text-muted">
                Folders are available on this device.
              </p>
            ) : null}
            {folderError ? (
              <p role="alert" className="px-2.5 py-1 text-xs text-muted">
                Could not open the folder picker.
              </p>
            ) : null}
            <SelectRow onClick={() => showRepositories(true)}>
              <GitHubIcon />
              <span className="flex-1">GitHub repositories</span>
              <ChevronRight size={14} aria-hidden="true" />
            </SelectRow>
          </>
        )}
      </ContextPopover>
    </section>
  );
}
