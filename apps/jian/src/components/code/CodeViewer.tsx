import { memo, useMemo } from 'react';
import { hunksOf } from '../../lib/diff';
import type { Piece } from '../../lib/highlight';
import type { DiffLine } from '../../lib/toolCalls';
import { useHighlight } from './useHighlight';

/** Lines drawn together: those far from what is seen are not laid out. */
const CHUNK = 100;
const LINE_REM = 1.25;

const Text = memo(function Text({ pieces }: { pieces: Piece[] | undefined }) {
  return pieces?.map(({ text, className }, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a piece is the place it has in its line.
    <span key={at} className={className || undefined}>
      {text}
    </span>
  ));
});

const number = 'inline-block shrink-0 pr-3 text-right text-muted/55 tabular-nums select-none';

const wide = (last: number) => ({ width: `${String(last).length + 2.5}ch` });

interface Look {
  /** Long lines go on below, and not to the side. */
  wraps?: boolean;
  className?: string;
  label?: string;
}

const body = 'min-w-0 flex-1 pr-4';
const wrapped = 'whitespace-pre-wrap [overflow-wrap:anywhere]';

/** Code, as it is read everywhere: told apart by its language, with the numbers of its lines. */
export function CodeViewer({
  text,
  language = '',
  numbers = true,
  wraps = false,
  className = '',
  label,
}: Look & { text: string; language?: string; numbers?: boolean }) {
  const lines = useHighlight(text, language);
  const chunks = Array.from({ length: Math.ceil(lines.length / CHUNK) }, (_, at) => at * CHUNK);

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls is reached by the keyboard.
    <section tabIndex={0} aria-label={label} className={`code overflow-auto ${className}`}>
      <pre>
        <code className={`block ${wraps ? '' : 'w-max min-w-full'}`}>
          {chunks.map((from) => (
            <span
              key={from}
              className="block [content-visibility:auto]"
              style={{
                containIntrinsicHeight: `auto ${Math.min(CHUNK, lines.length - from) * LINE_REM}rem`,
              }}
            >
              {lines.slice(from, from + CHUNK).map((pieces, at) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: a line is the place it has.
                  key={at}
                  className={`flex min-h-5 ${numbers ? '' : 'pl-4'}`}
                >
                  {numbers ? (
                    <span aria-hidden="true" className={number} style={wide(lines.length)}>
                      {from + at + 1}
                    </span>
                  ) : null}
                  <span className={`${body} ${wraps ? wrapped : 'whitespace-pre'}`}>
                    <Text pieces={pieces} />
                  </span>
                </span>
              ))}
            </span>
          ))}
        </code>
      </pre>
    </section>
  );
}

const grounds = { '+': 'bg-good/12', '-': 'bg-bad/12', ' ': '' };
const signs = { '+': 'text-good', '-': 'text-bad', ' ': 'text-transparent' };

/** What changed in some code. Of one whose places are known, what did not change is left out. */
export function DiffViewer({
  lines,
  language = '',
  numbers = false,
  wraps = false,
  className = '',
  label,
}: Look & { lines: DiffLine[]; language?: string; numbers?: boolean }) {
  // Each side is told apart as the whole it is: half of one line and half of another is neither.
  const before = useHighlight(
    useMemo(() => side(lines, '+'), [lines]),
    language,
  );
  const after = useHighlight(
    useMemo(() => side(lines, '-'), [lines]),
    language,
  );
  const hunks = useMemo(() => hunksOf(lines, numbers ? 3 : lines.length), [lines, numbers]);

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls is reached by the keyboard.
    <section tabIndex={0} aria-label={label} className={`code overflow-auto ${className}`}>
      <pre>
        <code className={`block ${wraps ? '' : 'w-max min-w-full'}`}>
          {hunks.map((hunk, at) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: a place is where it is among the others.
              key={at}
              className="block"
            >
              {hunk.skipped > 0 ? (
                <span className="block px-4 py-1 text-[11px] text-muted select-none">
                  {hunk.skipped === 1 ? '1 line as it was' : `${hunk.skipped} lines as they were`}
                </span>
              ) : null}
              {hunk.lines.map(({ sign, before: was, after: is }) => (
                <span key={`${was}:${is}`} className={`flex min-h-5 ${grounds[sign]}`}>
                  {numbers ? (
                    <span aria-hidden="true" className={number} style={wide(lines.length)}>
                      {is ?? was}
                    </span>
                  ) : null}
                  <span
                    className={`w-6 shrink-0 select-none ${numbers ? '' : 'pl-3'} ${signs[sign]}`}
                  >
                    {sign}
                  </span>
                  <span className={`${body} ${wraps ? wrapped : 'whitespace-pre'}`}>
                    <Text pieces={is === null ? before[(was ?? 1) - 1] : after[is - 1]} />
                  </span>
                </span>
              ))}
            </span>
          ))}
        </code>
      </pre>
    </section>
  );
}

const side = (lines: DiffLine[], without: '+' | '-') =>
  lines
    .filter(({ sign }) => sign !== without)
    .map(({ text }) => text)
    .join('\n');
