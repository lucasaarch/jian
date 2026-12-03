import type { ArtifactFolderView } from '@jian/protocol';
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useFolderActions } from '../../hooks/useArtifacts';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { RenameDialog } from '../RenameDialog';

/** What can be done to a folder. */
export function FolderMenu({
  gatewayUrl,
  folder: { id, name },
  onDeleted,
}: {
  gatewayUrl: string;
  folder: ArtifactFolderView;
  onDeleted?: () => void;
}) {
  const { rename, remove } = useFolderActions(gatewayUrl);
  const [asking, setAsking] = useState<'name' | 'remove' | null>(null);
  const close = (open: boolean) => {
    if (!open) setAsking(null);
  };

  return (
    <>
      <ActionMenu
        label={`More about ${name}`}
        actions={[
          { label: 'Rename', icon: Pencil, onSelect: () => setAsking('name') },
          { label: 'Delete', icon: Trash2, danger: true, onSelect: () => setAsking('remove') },
        ]}
      />
      <RenameDialog
        open={asking === 'name'}
        title="Rename folder"
        name={name}
        maxLength={80}
        busy={rename.isPending}
        onOpenChange={close}
        onRename={(next) => rename.mutate({ id, name: next }, { onSuccess: () => setAsking(null) })}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Delete ${name}?`}
        text="What is in it is kept, in no folder. The folder goes for everyone of the workspace."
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
