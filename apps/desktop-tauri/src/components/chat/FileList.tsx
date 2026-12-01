import type { AttachmentView } from '@jian/protocol';
import { File as FileIcon, FileText, ImageIcon } from 'lucide-react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useFilePicture } from '../../hooks/useFiles';
import { sizeText } from '../../lib/files';
import { saveFile } from '../../platform/saveFile';
import { readFile } from '../../platform/threadsApi';

function OneFile({
  gatewayUrl,
  threadId,
  file,
}: {
  gatewayUrl: string;
  threadId: string;
  file: AttachmentView;
}) {
  const picture = useFilePicture(gatewayUrl, threadId, file);
  const Icon = file.kind === 'image' ? ImageIcon : file.kind === 'text' ? FileText : FileIcon;
  const keep = async () => {
    try {
      const name = await saveFile(file.name, await readFile(gatewayUrl, threadId, file.id));
      toast.success('Downloaded', { description: name });
    } catch (error) {
      toast.error(messageOf(error));
    }
  };

  return (
    <button
      type="button"
      aria-label={`Download ${file.name}`}
      title={file.name}
      onClick={() => void keep()}
      className="max-w-full min-w-0 overflow-hidden rounded-2xl border border-glass-edge bg-surface text-left transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-accent"
    >
      {picture ? (
        <img
          src={picture}
          alt={file.name}
          className="max-h-64 min-h-16 max-w-full min-w-16 bg-glass-hover object-cover sm:max-w-72"
        />
      ) : (
        <span className="flex min-w-0 items-center gap-3 px-3.5 py-2.5">
          <Icon size={18} strokeWidth={1.6} aria-hidden="true" className="shrink-0 text-muted" />
          <span className="grid min-w-0 grid-cols-1">
            <span className="truncate text-[13px]">{file.name}</span>
            <span className="truncate text-xs text-muted">{sizeText(file.size)}</span>
          </span>
        </span>
      )}
    </button>
  );
}

/** The files of a message, each to be kept by pressing it. */
export function FileList({
  gatewayUrl,
  threadId,
  files,
}: {
  gatewayUrl: string;
  threadId: string;
  files: AttachmentView[];
}) {
  if (files.length === 0) return null;
  return (
    <ul
      aria-label="Files"
      className="flex max-w-[34rem] min-w-0 flex-wrap items-end justify-end gap-2 justify-self-end"
    >
      {files.map((file) => (
        <li key={file.id} className="flex max-w-full min-w-0">
          <OneFile gatewayUrl={gatewayUrl} threadId={threadId} file={file} />
        </li>
      ))}
    </ul>
  );
}
