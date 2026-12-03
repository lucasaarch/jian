import type { ArtifactView } from '@jian/protocol';
import { Copy, FolderInput, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useArtifactActions, useArtifactFolders, useFolderActions } from '../../hooks/useArtifacts';

import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { RenameDialog } from '../RenameDialog';
import { MoveDialog } from './MoveDialog';

/** What can be done to an artifact. */
export function ArtifactMenu({
  gatewayUrl,
  artifact,
  onOpen,
  onDeleted,
}: {
  gatewayUrl: string;
  artifact: ArtifactView;
  /** Shows another: the copy that was made. */
  onOpen: (artifactId: string) => void;
  onDeleted?: () => void;
}) {
  const { id, title, pinned } = artifact;
  const { update, duplicate, remove } = useArtifactActions(gatewayUrl);
  const [asking, setAsking] = useState<'name' | 'move' | 'folder' | 'remove' | null>(null);
  const folders = useArtifactFolders(gatewayUrl);
  const { create } = useFolderActions(gatewayUrl);
  const move = (folderId: string | null) =>
    update.mutate({ id, folderId: folderId ?? '' }, { onSuccess: () => setAsking(null) });
  const close = (open: boolean) => {
    if (!open) setAsking(null);
  };

  return (
    <>
      <ActionMenu
        label={`More about ${title}`}
        actions={[
          { label: 'Rename', icon: Pencil, onSelect: () => setAsking('name') },
          {
            label: pinned ? 'Unpin' : 'Pin',
            icon: pinned ? PinOff : Pin,
            onSelect: () => update.mutate({ id, pinned: !pinned }),
          },
          { label: 'Move to…', icon: FolderInput, onSelect: () => setAsking('move') },
          {
            label: 'Duplicate',
            icon: Copy,
            onSelect: () =>
              duplicate.mutate(id, { onSuccess: ({ artifact: copy }) => onOpen(copy.id) }),
          },

          {
            label: 'Delete',
            icon: Trash2,
            danger: true,
            onSelect: () => setAsking('remove'),
          },
        ]}
      />
      <RenameDialog
        open={asking === 'name'}
        title="Rename artifact"
        name={title}
        maxLength={120}
        busy={update.isPending}
        onOpenChange={close}
        onRename={(name) =>
          update.mutate({ id, title: name }, { onSuccess: () => setAsking(null) })
        }
      />
      <MoveDialog
        open={asking === 'move'}
        artifact={artifact}
        folders={folders ?? []}
        onMove={move}
        onNewFolder={() => setAsking('folder')}
        onOpenChange={close}
      />
      <RenameDialog
        open={asking === 'folder'}
        title="New folder"
        name=""
        maxLength={80}
        action="Create and move"
        busy={create.isPending || update.isPending}
        onOpenChange={close}
        onRename={(name) => create.mutate(name, { onSuccess: (folder) => move(folder.id) })}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Delete ${title}?`}
        text="Every version of it is deleted. This cannot be undone."
        action="Delete"
        busy={remove.isPending}
        onOpenChange={close}
        onConfirm={() =>
          remove.mutate(id, {
            onSuccess: () => {
              setAsking(null);
              onDeleted?.();
            },
          })
        }
      />
    </>
  );
}
