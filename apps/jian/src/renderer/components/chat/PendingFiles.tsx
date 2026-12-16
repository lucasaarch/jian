import { FileIcon, X } from 'lucide-react';
import { type DraftAttachment, isImageAttachment, sizeText } from '../../lib/chat/attachments';
import { AttachmentImagePreview } from './AttachmentImagePreview';

export function PendingFiles({
  files,
  onRemove,
  disabled,
}: {
  files: DraftAttachment[];
  onRemove: (id: string) => void;
  disabled: boolean;
}) {
  if (!files.length) return null;

  return (
    <ul aria-label="Attached files" className="flex min-w-0 flex-wrap gap-2 px-1 pt-1">
      {files.map(({ id, file }) => (
        <li
          key={id}
          className="flex max-w-60 min-w-0 items-center gap-2 rounded-panel border border-glass-edge bg-glass-hover p-1.5"
        >
          {isImageAttachment({ id, file }) ? (
            <AttachmentImagePreview file={file} />
          ) : (
            <span className="grid size-9 shrink-0 place-items-center rounded-control bg-glass-press text-muted">
              <FileIcon size={16} aria-hidden="true" />
            </span>
          )}
          <span className="grid min-w-0 flex-1">
            <span className="truncate text-[13px]">{file.name}</span>
            <span className="text-xs text-muted">{sizeText(file.size)}</span>
          </span>
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            disabled={disabled}
            onClick={() => onRemove(id)}
            className="grid size-6 shrink-0 place-items-center rounded-full text-muted hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-45"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
