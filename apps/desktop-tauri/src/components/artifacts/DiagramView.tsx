import { useId } from 'react';
import { type Drawing, NODE } from '../../lib/diagram';

const MARGIN = 72;

/** A drawing of nodes and what joins them. */
export function DiagramView({
  drawing,
  title,
  fits = false,
}: {
  drawing: Drawing;
  title: string;
  /** All of it in the room there is, however small that makes it. */
  fits?: boolean;
}) {
  // Two on one page must not share it: the one that goes first would take it away.
  const arrow = useId();
  const { nodes, edges, width, height } = drawing;
  const wide = width + MARGIN * 2;
  const tall = height + MARGIN * 2;

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls is reached by the keyboard.
    <div tabIndex={0} className="grid size-full place-items-center overflow-auto overscroll-none">
      <svg
        role="img"
        aria-label={title}
        viewBox={`${-MARGIN} ${-MARGIN} ${wide} ${tall}`}
        style={fits ? undefined : { width: wide, height: tall }}
        className={fits ? 'size-full' : 'max-w-full'}
      >
        <defs>
          <marker
            id={arrow}
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0 0L8 4L0 8Z" className="fill-muted" />
          </marker>
        </defs>
        {edges.map(({ key, path, label, x, y }) => (
          <g key={key}>
            <path
              d={path}
              markerEnd={`url(#${arrow})`}
              className="fill-none stroke-muted"
              strokeWidth={1.25}
            />
            {label ? (
              <text
                x={x}
                y={y}
                textAnchor="middle"
                dominantBaseline="central"
                paintOrder="stroke"
                className="fill-muted stroke-canvas text-[12px]"
                strokeWidth={5}
              >
                {label}
              </text>
            ) : null}
          </g>
        ))}
        {nodes.map(({ id, lines, x, y, height: tallness }) => (
          <g key={id} transform={`translate(${x} ${y})`}>
            <rect
              width={NODE.width}
              height={tallness}
              rx={16}
              className="fill-surface stroke-glass-edge"
            />
            {lines.map((line, at) => (
              <text
                // biome-ignore lint/suspicious/noArrayIndexKey: a line is the place it has.
                key={at}
                x={NODE.width / 2}
                y={NODE.padding + (at + 0.5) * NODE.line}
                textAnchor="middle"
                dominantBaseline="central"
                className="fill-ink text-[13px]"
              >
                {line}
              </text>
            ))}
          </g>
        ))}
      </svg>
    </div>
  );
}
