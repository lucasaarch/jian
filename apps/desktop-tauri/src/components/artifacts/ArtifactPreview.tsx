import type { ArtifactView } from '@jian/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useArtifact, useArtifactPicture } from '../../hooks/useArtifacts';
import { useShownTheme } from '../../hooks/useTheme';
import { isPictured } from '../../lib/artifactPreview';
import { drawingOf } from '../../lib/diagram';
import { cellsOf } from '../../lib/sheet';
import { Markdown } from '../chat/Markdown';
import { ArtifactIcon } from './ArtifactIcon';
import { DiagramView } from './DiagramView';

/** More of it than this is not seen at the size a preview has. */
const CHARS = 1500;
const ROWS = 12;
const COLUMNS = 6;

function FirstRows({ source }: { source: string }) {
  const rows = useMemo(
    () =>
      cellsOf(
        source
          .split('\n')
          .slice(0, ROWS * 8)
          .join('\n'),
      ).slice(0, ROWS),
    [source],
  );
  return (
    <table className="w-full table-fixed border-collapse text-[10px]">
      <tbody>
        {rows.map((row, line) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a row is the place it has.
          <tr key={line}>
            {Array.from({ length: Math.min(COLUMNS, rows[0]?.length ?? 0) }, (_, column) => (
              <td
                // biome-ignore lint/suspicious/noArrayIndexKey: so is a column.
                key={column}
                className={`truncate border border-glass-edge px-1.5 py-0.5 ${row[column]?.kind === 'number' ? 'text-right tabular-nums' : ''} ${line === 0 ? 'font-medium' : ''}`}
              >
                {row[column]?.text}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The first of what an artifact looks like, read once it is about to be seen. */
export function ArtifactPreview({
  gatewayUrl,
  artifact,
}: {
  gatewayUrl: string;
  artifact: ArtifactView;
}) {
  const place = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !place.current) return;
    const observer = new IntersectionObserver(
      ([seen]) => {
        if (seen?.isIntersecting) setNear(true);
      },
      { rootMargin: '200px' },
    );
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [near]);

  const { id, kind } = artifact;
  const theme = useShownTheme();
  const { data } = useArtifact(gatewayUrl, near ? id : null, null);
  const picture = useArtifactPicture(gatewayUrl, data, theme);
  const source = data?.version.content ?? '';
  const drawing = useMemo(() => (kind === 'diagram' ? drawingOf(source) : null), [kind, source]);

  const shown = () => {
    if (isPictured(kind))
      return picture ? (
        <img src={picture} alt="" draggable={false} className="size-full object-cover object-top" />
      ) : null;
    if (!source) return null;
    if (kind === 'markdown')
      return (
        <div className="w-[200%] origin-top-left scale-50 px-8 py-7">
          <Markdown text={source.slice(0, CHARS)} />
        </div>
      );
    if (kind === 'sheet') return <FirstRows source={source} />;
    return drawing ? <DiagramView drawing={drawing} title="" fits /> : null;
  };
  const drawn = shown();

  return (
    <div
      ref={place}
      aria-hidden="true"
      inert
      className="relative grid aspect-16/10 overflow-hidden border-b border-glass-edge bg-canvas"
    >
      <span className="col-start-1 row-start-1 grid place-items-center text-muted/50">
        {drawn ? null : <ArtifactIcon kind={kind} size={26} />}
      </span>
      {drawn ? (
        <div className="col-start-1 row-start-1 min-h-0 min-w-0 animate-[preview-in_240ms_ease-out] overflow-hidden motion-reduce:animate-none">
          {drawn}
        </div>
      ) : null}
    </div>
  );
}
