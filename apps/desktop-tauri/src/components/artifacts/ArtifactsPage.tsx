import type { ArtifactFolderView } from '@jian/protocol';
import { Folder, FolderPlus, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import {
  useArtifactActions,
  useArtifactFolders,
  useArtifactList,
  useFolderActions,
} from '../../hooks/useArtifacts';
import { Button } from '../Button';
import { Page } from '../Page';
import { RenameDialog } from '../RenameDialog';
import { Select } from '../Select';
import { ArtifactTile } from './ArtifactTile';
import { FolderMenu } from './FolderMenu';

const ALL = 'all';
const PINNED = 'pinned';
const choices = [
  { value: ALL, label: 'All' },
  { value: PINNED, label: 'Pinned' },
  { value: 'html', label: 'Pages' },
  { value: 'react', label: 'Components' },
  { value: 'markdown', label: 'Documents' },
  { value: 'sheet', label: 'Sheets' },
  { value: 'deck', label: 'Slides' },
  { value: 'mermaid', label: 'Diagrams' },
  { value: 'diagram', label: 'Drawings' },
];

/** A folder among what is in none, which takes in what is dropped on it. */
function FolderTile({
  gatewayUrl,
  folder,
  over,
  onOpen,
}: {
  gatewayUrl: string;
  folder: ArtifactFolderView;
  /** Something is held over it. */
  over: boolean;
  onOpen: () => void;
}) {
  return (
    <li
      data-folder={folder.id}
      className={`relative flex min-w-0 items-center gap-3 rounded-3xl border py-2.5 pr-2 pl-4 transition-[background-color,border-color,scale] duration-200 hover:bg-hover ${over ? 'scale-[1.03] border-ink/35 bg-glass-press' : 'border-glass-edge bg-surface'}`}
    >
      <button
        type="button"
        aria-label={`Folder ${folder.name}`}
        onClick={onOpen}
        className="absolute inset-0 z-10 rounded-3xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      />
      <Folder size={17} strokeWidth={1.6} aria-hidden="true" className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate text-sm">{folder.name}</span>
      <span className="relative z-20">
        <FolderMenu gatewayUrl={gatewayUrl} folder={folder} />
      </span>
    </li>
  );
}

/** Everything the agents made, for whoever looks for one of them, and what is in one folder of it. */
export function ArtifactsPage({
  gatewayUrl,
  folderId,
  onOpen,
  onOpenFolder,
}: {
  gatewayUrl: string;
  folderId?: string;
  onOpen: (artifactId: string) => void;
  /** Null leads out of a folder. */
  onOpenFolder: (folderId: string | null) => void;
}) {
  const [typed, setTyped] = useState('');
  const [choice, setChoice] = useState(ALL);
  const [naming, setNaming] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const query = useDeferredValue(typed.trim());
  const looking = query !== '' || choice !== ALL;
  const folders = useArtifactFolders(gatewayUrl);
  const folder = folders?.find(({ id }) => id === folderId);
  const { create } = useFolderActions(gatewayUrl);
  const { update } = useArtifactActions(gatewayUrl);
  const { data, error, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = useArtifactList(
    gatewayUrl,
    {
      query,
      kind: choice === ALL || choice === PINNED ? null : choice,
      pinned: choice === PINNED,
      // Looked for, it is found wherever it is put.
      folder: folderId ?? (looking ? undefined : null),
    },
  );
  const items = data?.pages.flatMap((page) => page.items);
  const shownFolders = folderId || looking ? [] : (folders ?? []);

  return (
    <Page
      title={folderId ? (folder?.name ?? '') : 'Artifacts'}
      outer={folderId ? { label: 'Artifacts', onGo: () => onOpenFolder(null) } : undefined}
      actions={
        folder ? (
          <FolderMenu
            gatewayUrl={gatewayUrl}
            folder={folder}
            onDeleted={() => onOpenFolder(null)}
          />
        ) : folderId ? null : (
          <Button type="button" size="sm" onClick={() => setNaming(true)}>
            <FolderPlus size={14} aria-hidden="true" /> New folder
          </Button>
        )
      }
      toolbar={
        <>
          <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border border-glass-edge bg-glass-hover px-3.5 text-muted transition-colors focus-within:border-ink/25">
            <Search size={14} aria-hidden="true" className="shrink-0" />
            <input
              type="search"
              aria-label="Search artifacts"
              placeholder="Search"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted"
            />
          </label>
          <Select label="Show" value={choice} options={choices} onChange={setChoice} />
        </>
      }
    >
      <div className="grid grid-cols-1 gap-6">
        {shownFolders.length > 0 ? (
          <ul
            aria-label="Folders"
            className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3"
          >
            {shownFolders.map((one) => (
              <FolderTile
                key={one.id}
                gatewayUrl={gatewayUrl}
                folder={one}
                over={over === one.id}
                onOpen={() => onOpenFolder(one.id)}
              />
            ))}
          </ul>
        ) : null}
        {items && items.length > 0 ? (
          <ul
            aria-label="Artifacts"
            className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-4"
          >
            {items.map((artifact) => (
              <ArtifactTile
                key={artifact.id}
                gatewayUrl={gatewayUrl}
                artifact={artifact}
                onOpen={onOpen}
                onOver={setOver}
                onDrop={(to) => update.mutate({ id: artifact.id, folderId: to })}
              />
            ))}
          </ul>
        ) : items ? (
          <p className="py-16 text-center text-sm text-muted">
            {looking
              ? 'None is like that.'
              : folderId
                ? 'Nothing in it yet. Drag an artifact onto it, or move one from its menu.'
                : shownFolders.length > 0
                  ? 'Everything is in its folder.'
                  : 'Nothing yet. Ask an agent for a page, a document, a sheet or slides.'}
          </p>
        ) : error ? (
          <div role="alert" className="grid justify-items-center gap-3 py-16">
            <p className="text-sm text-bad">{messageOf(error)}</p>
            <Button type="button" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : null}
        {hasNextPage ? (
          <Button
            type="button"
            size="sm"
            className="justify-self-center"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
          >
            Show more
          </Button>
        ) : null}
      </div>
      <RenameDialog
        open={naming}
        title="New folder"
        name=""
        maxLength={80}
        action="Create"
        busy={create.isPending}
        onOpenChange={setNaming}
        onRename={(name) => create.mutate(name, { onSuccess: () => setNaming(false) })}
      />
    </Page>
  );
}
