'use client';

import type { CodeDiff } from '../../lib/api';
import type { Segment } from '../ui/highlight';

type Hunk = CodeDiff['hunks'][number];
type Line = Hunk['lines'][number];

/** One row of a diff, with one number: where the line is now, or where it was if it is gone. */
export function DiffLine({
  line,
  segments,
}: {
  line: Pick<Line, 'kind' | 'old' | 'new'>;
  segments: Segment[];
}) {
  return (
    <div className="code-diff-line" data-kind={line.kind}>
      <span className="code-diff-number">{line.new ?? line.old}</span>
      <code>
        {segments.map((segment, at) =>
          segment.className ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: segments of a line never reorder.
            <span key={at} className={segment.className}>
              {segment.text}
            </span>
          ) : (
            segment.text
          ),
        )}
      </code>
    </div>
  );
}

/** Where two lines part: the characters around the middle that they share are left alone. */
function middleOf(line: string, other: string): [number, number] {
  const most = Math.min(line.length, other.length);
  let start = 0;
  while (start < most && line[start] === other[start]) start += 1;
  let end = 0;
  while (end < most - start && line.at(-1 - end) === other.at(-1 - end)) end += 1;
  return [start, line.length - end];
}

/** The coloured pieces of a line with `[from, to)` marked, cut wherever the range cuts them. */
function marked(segments: Segment[], [from, to]: [number, number]): Segment[] {
  if (from >= to) return segments;
  const pieces: Segment[] = [];
  let at = 0;
  for (const segment of segments) {
    const start = at;
    const end = at + segment.text.length;
    at = end;
    const cuts = [
      start,
      Math.max(start, Math.min(from, end)),
      Math.min(end, Math.max(to, start)),
      end,
    ];
    for (let index = 0; index < 3; index += 1) {
      const [left = 0, right = 0] = [cuts[index], cuts[index + 1]];
      if (left === right) continue;
      const className = [segment.className, index === 1 && 'code-diff-changed']
        .filter(Boolean)
        .join(' ');
      pieces.push({
        text: segment.text.slice(left - start, right - start),
        ...(className ? { className } : {}),
      });
    }
  }
  return pieces;
}

/**
 * Marks what changed inside a line replaced by another. A run of removed lines followed by a run
 * of added ones is paired in order, as a reader compares them; a line with no partner was only
 * added or only removed, and its band already says all of it.
 */
export function markChanges(lines: Line[], segments: Segment[][]): Segment[][] {
  const result = [...segments];
  let index = 0;
  while (index < lines.length) {
    const dels = index;
    while (lines[index]?.kind === 'del') index += 1;
    const adds = index;
    while (lines[index]?.kind === 'add') index += 1;
    const pairs = Math.min(adds - dels, index - adds);
    for (let pair = 0; pair < pairs; pair += 1) {
      const gone = dels + pair;
      const fresh = adds + pair;
      const before = lines[gone]?.text ?? '';
      const after = lines[fresh]?.text ?? '';
      result[gone] = marked(result[gone] ?? [], middleOf(before, after));
      result[fresh] = marked(result[fresh] ?? [], middleOf(after, before));
    }
    if (index === dels) index += 1;
  }
  return result;
}

/** A hunk with no lines on the new side names the line it comes after, as git writes it. */
const startOf = (hunk: Hunk) => (hunk.newLines ? hunk.newStart : hunk.newStart + 1);
const endOf = (hunk: Hunk) => startOf(hunk) + hunk.newLines;

/** A static count of unchanged lines between two changed hunks. */
export function DiffGap({ index, diff }: { index: number; diff: CodeDiff }) {
  const above = diff.hunks[index - 1];
  const below = diff.hunks[index];
  if (!above || !below) return null;
  const count = startOf(below) - endOf(above);
  if (count <= 0) return null;

  return (
    <div className="code-diff-gap">
      <span className="code-diff-gap-label">
        {count} unmodified {count === 1 ? 'line' : 'lines'}
      </span>
    </div>
  );
}
