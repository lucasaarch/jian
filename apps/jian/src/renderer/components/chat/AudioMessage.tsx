import { Menu } from '@base-ui/react/menu';
import { ChevronRight, Download, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ensureSuccess, gatewayBaseUrl } from '../../api/client';
import { isAudioType } from '../../lib/chat/attachments';
import type { UserAudio } from '../../lib/chat/messages';
import type { ConversationAudio } from '../../lib/chat/turnRows';
import { AudioPlayer } from '../ui/AudioPlayer';
import { Disclosure } from '../ui/Disclosure';
import { RowContextMenu, rowMenuItem } from '../ui/RowContextMenu';

type Clip = { url: string; fileName?: string; blob: Blob };

export function GeneratedAudio({ row, gatewayId }: { row: ConversationAudio; gatewayId: string }) {
  const source = `${gatewayBaseUrl(gatewayId)}/v1/media/audio/${encodeURIComponent(row.audioId)}`;
  return <AudioMessage key={source} source={source} text={row.speechText} />;
}

export function ReceivedAudio({
  audio,
  fileUrl,
}: {
  audio: UserAudio;
  fileUrl: (id: string) => string | undefined;
}) {
  if (!('mediaType' in audio)) return <Transcript text={audio.transcript} />;
  const source = 'id' in audio ? fileUrl(audio.id) : undefined;
  return (
    <AudioMessage
      key={source}
      source={source}
      mediaType={audio.mediaType}
      data={'data' in audio ? audio.data : undefined}
      text={'transcript' in audio ? audio.transcript : undefined}
    />
  );
}

function AudioMessage({
  source,
  text,
  mediaType,
  data,
}: {
  source?: string;
  text?: string;
  mediaType?: string;
  data?: string;
}) {
  const article = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [clip, setClip] = useState<Clip | null>(null);
  const [failed, setFailed] = useState(false);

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
      let audio: Blob;
      if (data && mediaType && isAudioType(mediaType)) {
        const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
        audio = new Blob([bytes], { type: mediaType });
      } else {
        if (!source) throw new Error('Missing recording.');
        const response = ensureSuccess({
          response: await fetch(source, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
          }),
        });
        audio = await response.blob();
        // Conversation downloads are served as octet-stream. Only restore supported audio types.
        if (mediaType && isAudioType(mediaType)) audio = audio.slice(0, audio.size, mediaType);
      }
      const extension =
        audio.type === 'audio/wav' ? 'wav' : audio.type === 'audio/mpeg' ? 'mp3' : null;
      if (!(mediaType ? isAudioType(mediaType) : extension) || !audio.size)
        throw new Error('Invalid audio file.');
      if (controller.signal.aborted) return;
      // A local Blob supports seeking even when the gateway cannot serve byte ranges.
      objectUrl = URL.createObjectURL(audio);
      setClip({
        url: objectUrl,
        fileName: extension ? `voice-reply.${extension}` : undefined,
        blob: audio,
      });
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source, visible, failed, data, mediaType]);

  return (
    <figure
      ref={article}
      className={
        mediaType
          ? '-mr-1 -ml-2 grid w-72 min-w-0 max-w-[calc(100%+0.75rem)] gap-2 not-last:mb-2'
          : 'grid w-full min-w-0 max-w-sm gap-2'
      }
    >
      {clip && mediaType ? (
        <AudioPlayer src={clip.url} blob={clip.blob} label="voice message" />
      ) : clip ? (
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
          aria-label={mediaType ? 'Loading voice message' : 'Loading voice reply'}
        >
          <LoaderCircle aria-hidden="true" size={16} className="motion-safe:animate-spin" />
        </div>
      )}
      {text ? <Transcript text={text} /> : null}
    </figure>
  );
}

function Transcript({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const transcript = useId();
  return (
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
  );
}
