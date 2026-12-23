'use client';

import { useQueries } from '@tanstack/react-query';
import { Download, FileText, ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { Action } from '../../kit/action';
import { iconButton } from '../../kit/icon-button';
import type { GatewayApi } from '../../lib/api';
import { keys } from '../../lib/query/keys';
import { AudioPlayer } from '../ui';
import { MediaViewer } from './viewer';

export type LoadedMedia = Awaited<ReturnType<GatewayApi['media']>> & {
  url: string;
  /** A picture's own size in px, when it could be read. */
  width?: number;
  height?: number;
};

export const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** What a document is called when it came without a name, by its type. */
export const kindNames: Record<string, string> = {
  'application/pdf': 'PDF',
  'text/markdown': 'Markdown',
  'text/csv': 'CSV',
  'application/json': 'JSON',
  'text/plain': 'Text',
  'text/html': 'HTML',
  'application/xml': 'XML',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
  'application/vnd.oasis.opendocument.text': 'OpenDocument text',
  'application/vnd.oasis.opendocument.spreadsheet': 'OpenDocument spreadsheet',
  'application/vnd.oasis.opendocument.presentation': 'OpenDocument presentation',
  'application/msword': 'Word',
  'application/vnd.ms-excel': 'Excel',
  'application/vnd.ms-powerpoint': 'PowerPoint',
  'application/rtf': 'Rich text',
  'application/zip': 'ZIP archive',
  'video/mp4': 'Video',
  'video/quicktime': 'Video',
  'video/webm': 'Video',
  'application/octet-stream': 'File',
};

/** Shown as text in the viewer; every other document is offered as a download. */
export const readsAsText = (mimeType: string) =>
  mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/xml';

export const nameOf = (media: LoadedMedia) =>
  media.name ?? `${kindNames[media.mimeType] ?? 'File'} document`;

/** How many pictures a mosaic shows before the last tile counts the rest. */
const MOSAIC_TILES = 4;
/** A picture alone fits this square, in px, at its own shape. */
const ALONE = 320;

type Fetched = LoadedMedia | { id: string; failed: true };

/** A picture's own size, read once with it, so its frame takes its shape before it shows. */
function measured(media: LoadedMedia): Promise<LoadedMedia> {
  if (!media.mimeType.startsWith('image/')) return Promise.resolve(media);

  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () =>
      resolve({ ...media, width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error('Image unavailable'));
    image.src = media.url;
  });
}

/** A box of this shape that fits ALONE square: as wide as it can be, no taller than wide. */
function fitted(width: number, height: number) {
  return {
    aspectRatio: `${width} / ${height}`,
    width: Math.round(Math.min(ALONE, (ALONE * width) / height)),
  };
}

/** The frame of a picture being drawn, in the shape it was asked for ("16:9"). */
export function drawnBox(aspect = '1:1') {
  const [width = 1, height = 1] = aspect.split(':').map(Number);
  return fitted(width, height);
}

/**
 * The box of a picture shown alone: its own shape once it is here, and before that the shape
 * it was drawn in, if it was, so the frame does not change size when it arrives.
 */
function aloneBox(media?: LoadedMedia, drawn?: string) {
  if (!media?.width || !media.height) return drawn ? drawnBox(drawn) : fitted(4, 3);

  const box = fitted(media.width, media.height);
  return { ...box, width: Math.min(box.width, media.width) };
}

/** Keep the same box while fetching. Revisiting a cached image skips the entrance. */
export function ImageTile({
  box,
  src,
  failed,
  retry,
  generating = false,
}: {
  box?: ReturnType<typeof fitted>;
  src?: string;
  failed?: boolean;
  retry?: () => void;
  generating?: boolean;
}) {
  const [pendingAtMount] = useState(!src);
  return (
    <div className="chat-image" style={box}>
      {src ? (
        <img src={src} alt="" data-enter={pendingAtMount || undefined} />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-muted">
          <ImageIcon size={18} aria-hidden="true" />
          <span role="status">
            {failed ? 'Unavailable' : generating ? 'Generating image…' : 'Loading…'}
          </span>
          {failed && retry && (
            <Action tone="outline" size="small" onClick={retry}>
              Retry
            </Action>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * What a message carries, laid out as a messaging app does: files and voice notes in a compact grid
 * first, then the pictures as one mosaic. Any picture or document opens in the viewer. Until an
 * attachment is here its tile is a frame at work, and a picture resolves into that same frame.
 */
export function MessageMedia({
  api,
  profileId,
  content,
  drawn,
  voiceReply = false,
}: {
  api: Pick<GatewayApi, 'media'>;
  profileId: string;
  content: string;
  /** The shape of the picture the agent drew for this message, while it loads ("16:9"). */
  drawn?: string;
  voiceReply?: boolean;
}) {
  const ids = [
    ...new Set(
      // A file posted in a group but not to the agent is noted with its id; it is still there.
      [
        ...content.matchAll(
          /\[(?:Attached media: |File not opened, it was not sent to you: [^\]]*?media ID )([0-9a-f-]{36})/g,
        ),
      ].map((match) => match[1] ?? ''),
    ),
  ];
  const [open, setOpen] = useState<LoadedMedia>();
  // An attachment never changes once stored, so each is read once and kept for the visit; one
  // that fails stays a failure until its tile is asked to try again.
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: keys.media(profileId, id),
      queryFn: (): Promise<Fetched> =>
        api
          .media(profileId, id)
          .then((media) => {
            const url = `data:${media.mimeType};base64,${media.data}`;
            // The same characters: as a slice of the address the browser engine holds them once,
            // where two strings doubled the memory of every attachment on screen.
            return measured({ ...media, url, data: url.slice(url.length - media.data.length) });
          })
          .catch(() => ({ id, failed: true as const })),
      staleTime: Number.POSITIVE_INFINITY,
    })),
  });

  if (!ids.length) return null;

  const entries = ids.map((id, index) => ({
    id,
    item:
      results[index]?.isFetching && results[index]?.data && 'failed' in results[index].data
        ? undefined
        : results[index]?.data,
    paused: results[index]?.fetchStatus === 'paused',
    retry: () => void results[index]?.refetch(),
  }));
  const loaded = entries.flatMap(({ item }) => (item && !('failed' in item) ? [item] : []));
  const images = loaded.filter((item) => item.mimeType.startsWith('image/'));
  const files = loaded.filter((item) => !item.mimeType.startsWith('image/'));
  // In the order they were sent, so a tile keeps its place from loading to loaded.
  const tiles = entries.filter(
    ({ item }) => !item || 'failed' in item || item.mimeType.startsWith('image/'),
  );
  const shown = tiles.slice(0, MOSAIC_TILES);
  const viewable = [...files.filter((item) => !item.mimeType.startsWith('audio/')), ...images];

  return (
    <div className="message-media">
      {files.length > 0 && (
        <ul className="message-files" data-count={files.length} aria-label="Attachments">
          {files.map((media) => (
            <li key={media.id}>
              {media.mimeType.startsWith('audio/') ? (
                <AudioPlayer
                  src={media.url}
                  label={voiceReply ? 'voice reply' : 'voice message'}
                  actions={
                    voiceReply ? (
                      <a
                        className={iconButton}
                        href={media.url}
                        download={nameOf(media)}
                        aria-label="Download audio"
                        title="Download audio"
                      >
                        <Download size={15} aria-hidden="true" />
                      </a>
                    ) : undefined
                  }
                />
              ) : (
                <button
                  type="button"
                  className="file-card"
                  title={nameOf(media)}
                  onClick={() => setOpen(media)}
                >
                  <span className="file-icon" aria-hidden="true">
                    <FileText size={18} />
                  </span>
                  <span className="file-text">
                    <strong>{nameOf(media)}</strong>
                    <small>
                      {kindNames[media.mimeType] ?? media.mimeType} · {size(media.bytes)}
                    </small>
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {shown.length > 0 && (
        <div className="mosaic" data-count={shown.length}>
          {shown.map(({ id, item, paused, retry }, index) => {
            const media = item && !('failed' in item) ? item : undefined;
            const hidden = index === MOSAIC_TILES - 1 ? tiles.length - MOSAIC_TILES : 0;
            // A read waiting for the gateway to come back is not at work: it resumes by itself.
            const failed = Boolean(item && 'failed' in item) || paused;

            return (
              <div key={id} className="mosaic-tile">
                <ImageTile
                  box={shown.length === 1 ? aloneBox(media, drawn) : undefined}
                  src={media?.url}
                  failed={failed}
                  retry={retry}
                />
                {media && (
                  <button
                    type="button"
                    className="mosaic-open"
                    aria-label={
                      hidden > 0
                        ? `Open ${hidden + 1} more images`
                        : `Open ${media.name ?? 'image'}`
                    }
                    onClick={() => setOpen(media)}
                  >
                    {hidden > 0 && <span className="mosaic-more">+{hidden}</span>}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {open && (
        <MediaViewer
          items={viewable}
          start={viewable.indexOf(open)}
          close={() => setOpen(undefined)}
        />
      )}
    </div>
  );
}
