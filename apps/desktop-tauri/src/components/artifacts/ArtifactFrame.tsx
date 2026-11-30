import { type CSSProperties, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Theme } from '../../lib/artifactDocument';
import { framePage } from '../../platform/artifactsApi';

const MAX_SAID = 400;
const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, MAX_SAID) : null);

/**
 * Where what an agent wrote runs. It is sealed, and stays so only as it is here:
 *
 * - `sandbox="allow-scripts"` and nothing more. With `allow-same-origin` it would be the panel, and
 *   on the person's own computer whoever is the panel is the owner.
 * - It loads the gateway's empty page, whose policy fetches nothing from anywhere, and is given the
 *   artifact as a message.
 * - Of what it says two things are heard, as text: that it failed, and a link that was pressed.
 */
export function ArtifactFrame({
  gatewayUrl,
  title,
  page,
  theme = 'light',
  className = 'size-full',
  style,
  onFailed,
  onLink,
}: {
  gatewayUrl: string;
  title: string;
  /** The artifact as a page, with all it needs in it. */
  page: string;
  theme?: Theme;
  className?: string;
  style?: CSSProperties;
  onFailed?: (why: string) => void;
  onLink?: (href: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [drawn, setDrawn] = useState(false);

  const hear = useEffectEvent(({ source, data }: MessageEvent) => {
    if (!frame.current || source !== frame.current.contentWindow) return;
    if (data?.ready === true) setReady(true);
    if (data?.said?.drawn === true) setDrawn(true);
    const failed = text(data?.said?.failed);
    const open = text(data?.said?.open);
    if (failed) onFailed?.(failed);
    else if (open) onLink?.(open);
  });
  useEffect(() => {
    const listen = (event: MessageEvent) => hear(event);
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);

  useEffect(() => {
    // Its origin is nobody's, so it cannot be named; what is sent is the artifact and nothing else.
    if (ready) frame.current?.contentWindow?.postMessage({ draw: page, theme }, '*');
  }, [ready, page, theme]);

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      src={framePage(gatewayUrl)}
      // Until it is drawn it is the browser's own empty page, and that is white.
      className={`block border-0 transition-opacity duration-150 motion-reduce:transition-none ${drawn ? 'opacity-100' : 'opacity-0'} ${className}`}
      style={{ colorScheme: theme, ...style }}
    />
  );
}
