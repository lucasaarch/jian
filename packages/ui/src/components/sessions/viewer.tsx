'use client';

import { ChevronLeft, ChevronRight, CodeXml, Download, Eye } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Action } from '../../kit/action';
import { Overlay, OverlayActions } from '../../kit/overlay';
import { type LoadedMedia, nameOf } from './media';
import { MediaReader, RENDERED, textView } from './reader';

/**
 * The attachments of one message, one at a time over the whole screen, each read as its format
 * is (reader.tsx). The arrows and the keyboard move between them; Escape, the close button and
 * a click outside close it.
 */
export function MediaViewer({
  items,
  start,
  close,
}: {
  items: LoadedMedia[];
  start: number;
  close: () => void;
}) {
  const [index, setIndex] = useState(Math.max(start, 0));
  const [open, setOpen] = useState(true);
  const [source, setSource] = useState(false);
  const leave = () => setOpen(false);
  const media = items[index];
  const many = items.length > 1;
  const step = (by: number) => {
    setIndex((current) => (current + by + items.length) % items.length);
    setSource(false);
  };
  const text = useMemo(() => (media ? textView(media) : undefined), [media]);

  if (!media) return null;

  return (
    <Overlay
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(shown) => !shown && close()}
      title={nameOf(media)}
      size="media"
      onClick={(event) => {
        // The space around a document is part of the pane, but dismisses it like the backdrop.
        const target = event.target as HTMLElement;
        if (target === event.currentTarget || target.matches('.viewer, .viewer-stage')) leave();
      }}
      onKeyDown={(event) => {
        if (many && event.key === 'ArrowRight') step(1);
        if (many && event.key === 'ArrowLeft') step(-1);
      }}
    >
      <div className="viewer">
        <OverlayActions>
          {many && (
            <div className="mr-auto flex items-center gap-1">
              <button
                type="button"
                className="viewer-button"
                aria-label="Previous"
                onClick={() => step(-1)}
              >
                <ChevronLeft size={22} />
              </button>
              <span className="font-mono text-xs text-white/70">
                {index + 1} / {items.length}
              </span>
              <button
                type="button"
                className="viewer-button"
                aria-label="Next"
                onClick={() => step(1)}
              >
                <ChevronRight size={22} />
              </button>
            </div>
          )}
          {text && RENDERED.has(media.mimeType) && (
            <button
              type="button"
              className="viewer-button"
              aria-label={source ? 'Show preview' : 'Show source'}
              aria-pressed={source}
              onClick={() => setSource(!source)}
            >
              {source ? <Eye size={18} /> : <CodeXml size={18} />}
            </button>
          )}
          <a
            className="viewer-button"
            href={media.url}
            download={nameOf(media)}
            aria-label="Download"
          >
            <Download size={18} />
          </a>
          <Action tone="quiet" onClick={leave}>
            OK
          </Action>
        </OverlayActions>
        <div className="viewer-stage">
          <MediaReader media={media} text={text} source={source} dismiss={leave} />
        </div>
      </div>
    </Overlay>
  );
}
