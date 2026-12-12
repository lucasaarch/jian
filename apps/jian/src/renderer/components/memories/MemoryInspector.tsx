import { Menu } from '@base-ui/react/menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, Pencil, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { GatewayHttpError } from '../../api/errors';
import { memoryMutations, memoryQuery } from '../../queries/memories';
import { Markdown } from '../chat/Markdown';
import { Inspector, ToolbarItem } from '../shell/slots';
import { Button } from '../ui/Button';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { popupOption, popupSurface } from '../ui/popup';
import { ToolbarButton } from '../ui/ToolbarButton';
import { MemoryEditor } from './MemoryEditor';
import { MemoryLinks } from './MemoryLinks';
import { MemoryMark, memoryTimestamp } from './MemoryMark';

interface MemoryInspectorProps {
  gatewayId: string;
  agentId: string;
  memoryKey?: string;
  onClose: () => void;
  onOpen: (key: string) => void;
}

export function MemoryInspector({
  gatewayId,
  agentId,
  memoryKey,
  onClose,
  onOpen,
}: MemoryInspectorProps) {
  return (
    <Inspector veil onClose={onClose}>
      <ToolbarItem placement="start">
        <span className="min-w-0 truncate px-2 text-sm font-medium" title={memoryKey}>
          {memoryKey ?? 'New memory'}
        </span>
      </ToolbarItem>
      {memoryKey === undefined ? (
        <>
          <ToolbarItem placement="end">
            <ToolbarButton icon={X} label="Close memory inspector" onClick={onClose} />
          </ToolbarItem>
          <div className="under-toolbar min-h-0 flex-1 overflow-y-auto p-4">
            <MemoryEditor
              gatewayId={gatewayId}
              agentId={agentId}
              onCancel={onClose}
              onSaved={onOpen}
            />
          </div>
        </>
      ) : (
        <SavedMemory {...{ gatewayId, agentId, memoryKey, onClose, onOpen }} />
      )}
    </Inspector>
  );
}

function SavedMemory({
  gatewayId,
  agentId,
  memoryKey,
  onClose,
  onOpen,
}: Required<MemoryInspectorProps>) {
  const client = useQueryClient();
  const detail = useQuery(memoryQuery(gatewayId, agentId, memoryKey));
  const remove = useMutation(memoryMutations(client, gatewayId, agentId).delete);
  const [editing, setEditing] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const [deleteVersion, setDeleteVersion] = useState<number>();
  const absent = detail.error instanceof GatewayHttpError && detail.error.status === 404;
  const memory = absent && !editing ? undefined : detail.data;
  return (
    <>
      <ToolbarItem placement="end">
        {memory && !editing ? (
          <>
            <ToolbarButton icon={Pencil} label="Edit memory" onClick={() => setEditing(true)} />
            <Menu.Root>
              <Menu.Trigger render={<ToolbarButton icon={Ellipsis} label="Memory actions" />} />
              <Menu.Portal>
                <Menu.Positioner align="end" sideOffset={8} className="z-[60]">
                  <Menu.Popup className={`${popupSurface} min-w-40 p-1.5`}>
                    <Menu.Item
                      className={`${popupOption} text-bad-ink`}
                      onClick={() => {
                        remove.reset();
                        setDeleteVersion(memory.version);
                      }}
                    >
                      <Trash2 size={15} aria-hidden="true" /> Delete memory
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          </>
        ) : null}
        <ToolbarButton icon={X} label="Close memory inspector" onClick={onClose} />
      </ToolbarItem>
      <div className="under-toolbar min-h-0 flex-1 overflow-y-auto p-4">
        {detail.isPending ? (
          <p className="text-sm text-muted" role="status">
            Loading memory…
          </p>
        ) : null}
        {detail.isError ? (
          <div role="alert" className="grid justify-items-start gap-2 pb-4 text-sm text-muted">
            <p>{absent ? 'This memory is no longer available.' : detail.error.message}</p>
            {!absent ? (
              <Button type="button" size="field" onClick={() => void detail.refetch()}>
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}
        {memory && editing ? (
          <MemoryEditor
            key={editorVersion}
            gatewayId={gatewayId}
            agentId={agentId}
            memory={memory}
            onCancel={() => setEditing(false)}
            onSaved={() => setEditing(false)}
            onReload={async () => {
              const result = await detail.refetch();
              if (result.isSuccess) setEditorVersion((version) => version + 1);
            }}
          />
        ) : null}
        {memory && !editing ? (
          <div className="grid min-w-0 grid-cols-1 gap-5">
            <header className="grid gap-1 text-sm text-muted">
              <div className="flex items-center gap-2 text-ink">
                <MemoryMark flash={Boolean(memory.expiresAt)} />
                {memory.expiresAt ? 'Flash memory' : 'Permanent memory'}
              </div>
              <p>Updated {memoryTimestamp(memory.updatedAt)}</p>
              {memory.expiresAt ? <p>Expires {memoryTimestamp(memory.expiresAt)}</p> : null}
            </header>
            <article aria-label="Memory content" className="min-w-0 wrap-anywhere">
              <Markdown text={memory.content} />
            </article>
            <MemoryLinks gatewayId={gatewayId} agentId={agentId} memory={memory} onOpen={onOpen} />
          </div>
        ) : null}
      </div>
      {deleteVersion !== undefined ? (
        <DeleteConfirmationDialog
          open
          name={memoryKey}
          title="Delete memory?"
          action="Delete memory"
          busy={remove.isPending}
          error={remove.error?.message}
          onOpenChange={(open) => {
            if (!open) setDeleteVersion(undefined);
          }}
          onConfirm={() =>
            remove.mutate(
              { key: memoryKey, version: deleteVersion },
              {
                onSuccess: onClose,
                onError: () => void detail.refetch(),
              },
            )
          }
        >
          The memory and its links will be permanently deleted.
        </DeleteConfirmationDialog>
      ) : null}
    </>
  );
}
