import type { DiffLine } from './toolCalls';

/** Two texts further apart than this are shown as one taken out and the other put in. */
const MAX_STEPS = 2000;

/** What changed from one text to another, line by line: the fewest lines that say it. */
export function diffOf(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end += 1;
  const same = (lines: string[]) => lines.map((text): DiffLine => ({ sign: ' ', text }));
  return [
    ...same(a.slice(0, start)),
    ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...same(end > 0 ? a.slice(-end) : []),
  ];
}

/** Myers' walk: how far each diagonal is reached in so many steps, and then the way back. */
function middle(a: string[], b: string[]): DiffLine[] {
  const all = (): DiffLine[] => [
    ...a.map((text): DiffLine => ({ sign: '-', text })),
    ...b.map((text): DiffLine => ({ sign: '+', text })),
  ];
  if (a.length === 0 || b.length === 0) return all();
  const reach = new Map([[1, 0]]);
  const trail: Map<number, number>[] = [];
  for (let steps = 0; steps <= Math.min(a.length + b.length, MAX_STEPS); steps += 1) {
    trail.push(new Map(reach));
    for (let k = -steps; k <= steps; k += 2) {
      const down =
        k === -steps || (k !== steps && (reach.get(k - 1) ?? -1) < (reach.get(k + 1) ?? -1));
      let x = down ? (reach.get(k + 1) ?? 0) : (reach.get(k - 1) ?? 0) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      reach.set(k, x);
      if (x >= a.length && x - k >= b.length) return back(a, b, trail);
    }
  }
  return all();
}

function back(a: string[], b: string[], trail: Map<number, number>[]): DiffLine[] {
  const lines: DiffLine[] = [];
  let x = a.length;
  let y = b.length;
  for (let steps = trail.length - 1; steps >= 0; steps -= 1) {
    const reach = trail[steps];
    const k = x - y;
    const down =
      k === -steps || (k !== steps && (reach?.get(k - 1) ?? -1) < (reach?.get(k + 1) ?? -1));
    const fromK = down ? k + 1 : k - 1;
    const fromX = reach?.get(fromK) ?? 0;
    const fromY = fromX - fromK;
    while (x > Math.max(fromX, 0) && y > Math.max(fromY, 0)) {
      x -= 1;
      y -= 1;
      lines.push({ sign: ' ', text: a[x] ?? '' });
    }
    if (steps > 0) {
      if (down) lines.push({ sign: '+', text: b[fromY] ?? '' });
      else lines.push({ sign: '-', text: a[fromX] ?? '' });
      x = fromX;
      y = fromY;
    }
  }
  return lines.reverse();
}

export interface Hunk {
  /** Lines that did not change and are not shown, before this. */
  skipped: number;
  lines: (DiffLine & { before: number | null; after: number | null })[];
}

/** Where a text changed, each place with some lines around it. */
export function hunksOf(lines: DiffLine[], around = 3): Hunk[] {
  const shown = new Set<number>();
  lines.forEach(({ sign }, at) => {
    if (sign !== ' ') for (let near = at - around; near <= at + around; near += 1) shown.add(near);
  });
  const hunks: Hunk[] = [];
  let before = 1;
  let after = 1;
  let skipped = 0;
  let open = false;
  lines.forEach((line, at) => {
    const numbers = {
      before: line.sign === '+' ? null : before,
      after: line.sign === '-' ? null : after,
    };
    if (line.sign !== '+') before += 1;
    if (line.sign !== '-') after += 1;
    if (!shown.has(at)) {
      skipped += 1;
      open = false;
      return;
    }
    if (!open) {
      hunks.push({ skipped, lines: [] });
      skipped = 0;
      open = true;
    }
    hunks.at(-1)?.lines.push({ ...line, ...numbers });
  });
  return hunks;
}
