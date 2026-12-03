import type { ArtifactFolderView, ArtifactView } from '@jian/protocol';
import { Check, Folder, FolderPlus, Inbox } from 'lucide-react';
import type { ReactNode } from 'react';
import { Dialog } from '../Dialog';

function Choice({
  icon,
  chosen = false,
  onClick,
  children,
}: {
  icon: ReactNode;
  chosen?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onClick}
      className="flex h-11 w-full min-w-0 items-center gap-3 rounded-xl px-3 text-left text-sm transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <span className="shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {chosen ? <Check size={15} aria-hidden="true" className="shrink-0" /> : null}
    </button>
  );
}

/** Which folder an artifact is to be in, or none. */
export function MoveDialog({
  open,
  artifact,
  folders,
  onMove,
  onNewFolder,
  onOpenChange,
}: {
  open: boolean;
  artifact: ArtifactView;
  folders: ArtifactFolderView[];
  /** Null is none. */
  onMove: (folderId: string | null) => void;
  onNewFolder: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Move ${artifact.title}`}>
      <div className="grid grid-cols-1 gap-4 p-7">
        <h2 className="pr-10 text-lg font-semibold tracking-tight wrap-anywhere">
          Move {artifact.title}
        </h2>
        <div className="-mx-3 grid grid-cols-1">
          <Choice
            icon={<Inbox size={16} strokeWidth={1.6} aria-hidden="true" />}
            chosen={artifact.folderId === null}
            onClick={() => onMove(null)}
          >
            No folder
          </Choice>
          {folders.map(({ id, name }) => (
            <Choice
              key={id}
              icon={<Folder size={16} strokeWidth={1.6} aria-hidden="true" />}
              chosen={artifact.folderId === id}
              onClick={() => onMove(id)}
            >
              {name}
            </Choice>
          ))}
          <Choice
            icon={<FolderPlus size={16} strokeWidth={1.6} aria-hidden="true" />}
            onClick={onNewFolder}
          >
            New folder
          </Choice>
        </div>
      </div>
    </Dialog>
  );
}
