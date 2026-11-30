import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useShownTheme } from '../../hooks/useTheme';
import { documentOf, type SealedKind, slidesOf, type Theme } from '../../lib/artifactDocument';
import { kindOf } from '../../lib/artifacts';
import { drawingOf } from '../../lib/diagram';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import { ConfirmDialog } from '../ConfirmDialog';
import { Markdown } from '../chat/Markdown';
import { ArtifactFrame } from './ArtifactFrame';
import { DeckView } from './DeckView';
import { DiagramView } from './DiagramView';
import { SheetView } from './SheetView';

const Unreadable = ({ children }: { children: string }) => (
  <p className="grid size-full place-items-center p-6 text-center text-sm text-muted">{children}</p>
);

/** An artifact that runs something, in the page that is sealed. */
function Sealed({
  gatewayUrl,
  kind,
  source,
  title,
  theme,
  onFailed,
  onLink,
}: {
  gatewayUrl: string;
  kind: SealedKind;
  source: string;
  title: string;
  theme: Theme;
  onFailed: (why: string) => void;
  onLink: (href: string) => void;
}) {
  const [page, setPage] = useState<string | null>(null);
  // A page is as it was written, whatever the panel's theme is.
  const shown = kind === 'html' ? 'light' : theme;

  useEffect(() => {
    let over = false;
    documentOf(kind, source, shown).then(
      (made) => {
        if (!over) setPage(made);
      },
      (error: unknown) => {
        if (!over) onFailed(error instanceof Error ? error.message : 'It could not be read.');
      },
    );
    return () => {
      over = true;
    };
  }, [kind, source, shown, onFailed]);

  return page === null ? null : (
    <ArtifactFrame
      gatewayUrl={gatewayUrl}
      title={title}
      page={page}
      theme={shown}
      className={`size-full ${kind === 'html' ? 'bg-white' : 'bg-surface'}`}
      onFailed={onFailed}
      onLink={onLink}
    />
  );
}

/** One version of an artifact, drawn. Nothing it runs reaches anything, and it leads nowhere unasked. */
export function ArtifactView({
  gatewayUrl,
  kind: given,
  source,
  title,
}: {
  gatewayUrl: string;
  kind: string;
  source: string;
  title: string;
}) {
  const theme = useShownTheme();
  const kind = kindOf({ kind: given });
  const [failure, setFailure] = useState<{ source: string; why: string } | null>(null);
  const [link, setLink] = useState('');
  const [asking, setAsking] = useState(false);
  const onFailed = useMemo(() => (why: string) => setFailure({ source, why }), [source]);
  // One at a time: the page may say as many as it likes, pressed or not.
  const onLink = (href: string) => {
    const address = webAddress(href);
    if (!address || asking) return;
    setLink(address);
    setAsking(true);
  };
  const slides = useMemo(() => (kind === 'deck' ? slidesOf(source) : null), [kind, source]);
  const drawing = useMemo(() => (kind === 'diagram' ? drawingOf(source) : null), [kind, source]);

  const drawn = () => {
    switch (kind) {
      case 'html':
      case 'react':
      case 'mermaid':
        return (
          <Sealed
            key={kind}
            gatewayUrl={gatewayUrl}
            kind={kind}
            source={source}
            title={title}
            theme={theme}
            onFailed={onFailed}
            onLink={onLink}
          />
        );
      case 'markdown':
        return (
          <div className="size-full overflow-y-auto overscroll-none">
            <article aria-label={title} className="mx-auto max-w-2xl px-6 py-8">
              <Markdown text={source} />
            </article>
          </div>
        );
      case 'sheet':
        return <SheetView source={source} title={title} />;
      case 'diagram':
        return drawing ? (
          <DiagramView drawing={drawing} title={title} />
        ) : (
          <Unreadable>This drawing cannot be read. Its source is under Code.</Unreadable>
        );
      case 'deck':
        return slides && slides.length > 0 ? (
          <DeckView
            gatewayUrl={gatewayUrl}
            slides={slides}
            title={title}
            onFailed={onFailed}
            onLink={onLink}
          />
        ) : (
          <Unreadable>These slides cannot be read. Their source is under Code.</Unreadable>
        );
      case null:
        return (
          <Unreadable>This version of Jian cannot draw it. Its source is under Code.</Unreadable>
        );
    }
  };

  return (
    <div className="relative flex size-full min-h-0 min-w-0 flex-col">
      <div className="min-h-0 min-w-0 flex-1">{drawn()}</div>
      {failure?.source === source ? (
        <p
          role="alert"
          className="max-h-24 shrink-0 overflow-y-auto border-t border-glass-edge bg-surface px-4 py-2.5 text-xs leading-relaxed text-bad [overflow-wrap:anywhere]"
        >
          {failure.why}
        </p>
      ) : null}
      <ConfirmDialog
        open={asking}
        title="Open this link?"
        text={link}
        action="Open"
        danger={false}
        onOpenChange={setAsking}
        onConfirm={() => {
          setAsking(false);
          openLink(link).catch(() => toast.error('The link could not be opened.'));
        }}
      />
    </div>
  );
}
