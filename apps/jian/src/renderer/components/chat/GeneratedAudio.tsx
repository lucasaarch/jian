import { Menu } from '@base-ui/react/menu';
import { AudioPlayer } from '@jian/ui/audio-player';
import { ChevronRight, Download, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ensureSuccess, gatewayBaseUrl } from '../../api/client';
import type { ConversationAudio } from '../../lib/chat/turnRows';
import { Disclosure } from '../ui/Disclosure';
import { RowContextMenu, rowMenuItem } from '../ui/RowContextMenu';

type Clip = { url: string; fileName: string; blob: Blob };

export function GeneratedAudio({ row, gatewayId }: { row: ConversationAudio; gatewayId: string }) {
  const source = `${gatewayBaseUrl(gatewayId)}/v1/media/audio/${encodeURIComponent(row.audioId)}`;
  return <VoiceReply key={source} source={source} text={row.speechText} />;
}

function VoiceReply({ source, text }: { source: string; text?: string }) {
  const article = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [clip, setClip] = useState<Clip | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const transcript = useId();

  useEffect(() => {
    const element = article.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '160px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || failed) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    async function load() {
      const response = ensureSuccess({
        response: await fetch(source, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        }),
      });
      const audio = await response.blob();
      const extension =
        audio.type === 'audio/wav' ? 'wav' : audio.type === 'audio/mpeg' ? 'mp3' : null;
      if (!extension || !audio.size) throw new Error('Invalid audio file.');
      if (controller.signal.aborted) return;
      // A local Blob supports seeking even when the gateway cannot serve byte ranges.
      objectUrl = URL.createObjectURL(audio);
      setClip({ url: objectUrl, fileName: `voice-reply.${extension}`, blob: audio });
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source, visible, failed]);

  return (
    <figure ref={article} className="grid w-full min-w-0 max-w-sm gap-2">
      {clip ? (
        <RowContextMenu
          label="Voice reply actions"
          tooltip="Voice reply actions"
          className="group/voice min-w-0"
          items={
            <Menu.LinkItem className={rowMenuItem} href={clip.url} download={clip.fileName}>
              <Download size={15} aria-hidden="true" />
              Download audio
            </Menu.LinkItem>
          }
        >
          {(trigger) => (
            <AudioPlayer
              src={clip.url}
              blob={clip.blob}
              label="voice reply"
              actions={
                <span className="transition-opacity motion-reduce:transition-none pointer-fine:opacity-0 group-hover/voice:opacity-100 group-focus-within/voice:opacity-100 group-data-menu-open/voice:opacity-100">
                  {trigger}
                </span>
              }
            />
          )}
        </RowContextMenu>
      ) : failed ? (
        <div className="flex min-h-11 flex-wrap items-center gap-2 text-sm text-muted">
          <span role="status">Could not load the audio.</span>
          <button
            type="button"
            className="rounded-control underline focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => setFailed(false)}
          >
            Retry
          </button>
        </div>
      ) : (
        <div
          className="flex h-11 items-center text-muted"
          role="status"
          aria-label="Loading voice reply"
        >
          <LoaderCircle aria-hidden="true" size={16} className="motion-safe:animate-spin" />
        </div>
      )}
      {text ? (
        <div className="grid min-w-0 gap-0.5 text-xs text-muted">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={transcript}
            onClick={() => setOpen(!open)}
            className="flex w-fit items-center gap-1 rounded-control py-0.5 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            Transcript
            <ChevronRight
              aria-hidden="true"
              size={12}
              className={`shrink-0 motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}
            />
          </button>
          <Disclosure id={transcript} open={open}>
            <p className="ml-1.5 border-l border-glass-edge py-1 pl-3 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {text}
            </p>
          </Disclosure>
        </div>
      ) : null}
    </figure>
  );
}
