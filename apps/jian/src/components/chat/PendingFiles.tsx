import { File as FileIcon, LoaderCircle, X } from 'lucide-react';
import { type PendingFile, sizeText } from '../../lib/files';

/** The files of what is being written: those on their way, and those that are there. */
export function PendingFiles({
  files,
  onRemove,
}: {
  files: PendingFile[];
  onRemove: (file: PendingFile) => void;
}) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attached files" className="flex min-w-0 flex-wrap gap-2 px-1 pt-1">
      {files.map((file) => (
        <li
          key={file.key}
          aria-busy={!file.sent}
          className="relative flex max-w-60 min-w-0 items-center gap-2.5 rounded-2xl border border-glass-edge bg-glass-hover py-1.5 pr-9 pl-1.5"
        >
          <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-glass-press text-muted">
            {file.thumb ? (
              <img src={file.thumb} alt="" className="size-full object-cover" />
            ) : file.sent ? (
              <FileIcon size={16} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <LoaderCircle
                size={16}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            )}
          </span>
          <span className="grid min-w-0 grid-cols-1">
            <span className="truncate text-[13px]">{file.name}</span>
            <span className="text-xs text-muted">
              {file.sent ? sizeText(file.size) : 'Sending…'}
            </span>
          </span>
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            onClick={() => onRemove(file)}
            className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted transition-colors hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
