import { Download, Eye, FileIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ReceivedFile } from '../../lib/chat/messages';
import { Overlay } from '../ui/Overlay';
import { Markdown } from './Markdown';

function decodeText(data: string) {
  try {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

function downloadBase64File(file: ReceivedFile) {
  if (!file.data) return;
  const bytes = Uint8Array.from(atob(file.data), (character) => character.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mediaType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function ReceivedFileAttachment({ file, href }: { file: ReceivedFile; href?: string }) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const preview = useMemo(
    () => (file.mediaType === 'text/plain' && file.data ? decodeText(file.data) : undefined),
    [file.data, file.mediaType],
  );

  return (
    <>
      <li className="flex min-w-0 items-center gap-2 rounded-lg bg-glass px-2 py-1 text-xs">
        <FileIcon size={13} className="shrink-0" aria-hidden="true" />
        {preview !== undefined ? (
          <button
            type="button"
            aria-label={`Preview ${file.filename}`}
            onClick={() => setPreviewOpen(true)}
            className="flex min-w-0 items-center gap-1 truncate text-left hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Eye size={13} className="shrink-0" aria-hidden="true" />
            {file.filename}
          </button>
        ) : (
          <span className="min-w-0 truncate">{file.filename}</span>
        )}
        {href ? (
          <a
            href={href}
            download={file.filename}
            aria-label={`Download ${file.filename}`}
            className="grid size-6 shrink-0 place-items-center rounded-control text-muted hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Download size={14} aria-hidden="true" />
          </a>
        ) : file.data ? (
          <button
            type="button"
            aria-label={`Download ${file.filename}`}
            onClick={() => downloadBase64File(file)}
            className="grid size-6 shrink-0 place-items-center rounded-control text-muted hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Download size={14} aria-hidden="true" />
          </button>
        ) : null}
      </li>
      {previewOpen && preview !== undefined ? (
        <Overlay open onOpenChange={setPreviewOpen} title={file.filename} size="page">
          <div className="px-6 py-5">
            <Markdown text={preview} />
          </div>
        </Overlay>
      ) : null}
    </>
  );
}
