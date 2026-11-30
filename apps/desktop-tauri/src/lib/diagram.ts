export const NODE = { width: 180, line: 20, padding: 14 };
const GAP = { across: 56, down: 72 };
const CHARS_PER_LINE = 22;
const MAX_LINES = 4;
/** More than these are not read as a drawing any more. */
const MAX_NODES = 400;

export interface DrawnNode {
  id: string;
  lines: string[];
  x: number;
  y: number;
  height: number;
}

export interface DrawnEdge {
  key: string;
  path: string;
  label: string | null;
  /** Where its label stands. */
  x: number;
  y: number;
}

export interface Drawing {
  nodes: DrawnNode[];
  edges: DrawnEdge[];
  width: number;
  height: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
const word = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/** A label in lines that fit a node; one too long ends where the room does. */
function linesOf(label: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const part of label.split(/\s+/).filter(Boolean)) {
    for (let at = 0; at < part.length; at += CHARS_PER_LINE) {
      const piece = part.slice(at, at + CHARS_PER_LINE);
      const longer = line ? `${line} ${piece}` : piece;
      if (line && longer.length > CHARS_PER_LINE) {
        lines.push(line);
        line = piece;
      } else line = longer;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= MAX_LINES) return lines.length > 0 ? lines : [''];
  return [...lines.slice(0, MAX_LINES - 1), `${lines[MAX_LINES - 1]?.slice(0, -1)}…`];
}

/**
 * A drawing of nodes and edges, laid out: each node a row below whatever leads to it, and rows
 * ordered so what is joined is near. Nothing when the source is no drawing.
 */
export function drawingOf(source: string): Drawing | null {
  let read: unknown;
  try {
    read = JSON.parse(source);
  } catch {
    return null;
  }
  if (!isRecord(read)) return null;
  const labels = new Map<string, string>();
  for (const { id, label } of list(read.nodes).slice(0, MAX_NODES))
    if (word(id)) labels.set(word(id), word(label) || word(id));
  if (labels.size === 0) return null;
  const links = list(read.edges)
    .map(({ from, to, label }) => ({ from: word(from), to: word(to), label: word(label) || null }))
    .filter(({ from, to }) => labels.has(from) && labels.has(to));

  // An edge that leads back to where it came from would push its row down for ever.
  const onward = new Map<string, string[]>([...labels.keys()].map((id) => [id, []]));
  const state = new Map<string, 'open' | 'done'>();
  const visit = (id: string) => {
    const stack = [{ id, next: 0 }];
    state.set(id, 'open');
    for (let top = stack.at(-1); top; top = stack.at(-1)) {
      const { id: at } = top;
      const link = links.filter(({ from }) => from === at)[top.next];
      top.next += 1;
      if (!link) {
        state.set(at, 'done');
        stack.pop();
      } else if (state.get(link.to) !== 'open' && link.to !== at) {
        onward.get(at)?.push(link.to);
        if (!state.has(link.to)) {
          state.set(link.to, 'open');
          stack.push({ id: link.to, next: 0 });
        }
      }
    }
  };
  for (const id of labels.keys()) if (!state.has(id)) visit(id);

  const into = new Map([...labels.keys()].map((id) => [id, 0]));
  for (const targets of onward.values())
    for (const id of targets) into.set(id, (into.get(id) ?? 0) + 1);
  const row = new Map([...labels.keys()].map((id) => [id, 0]));
  const ready = [...labels.keys()].filter((id) => into.get(id) === 0);
  for (let id = ready.shift(); id !== undefined; id = ready.shift()) {
    for (const to of onward.get(id) ?? []) {
      row.set(to, Math.max(row.get(to) ?? 0, (row.get(id) ?? 0) + 1));
      const left = (into.get(to) ?? 1) - 1;
      into.set(to, left);
      if (left === 0) ready.push(to);
    }
  }

  const rows: string[][] = [];
  for (const [id, at] of row) {
    rows[at] ??= [];
    rows[at].push(id);
  }
  const place = new Map<string, number>();
  for (const ids of rows) ids.forEach((id, at) => void place.set(id, at - (ids.length - 1) / 2));
  for (let pass = 0; pass < 4; pass += 1) {
    for (const ids of rows) {
      const middle = (id: string) => {
        const near = links
          .filter(({ from, to }) => from === id || to === id)
          .map(({ from, to }) => place.get(from === id ? to : from) ?? 0);
        return near.length > 0
          ? near.reduce((all, one) => all + one, 0) / near.length
          : (place.get(id) ?? 0);
      };
      const wanted = new Map(ids.map((id) => [id, middle(id)]));
      ids.sort((a, b) => (wanted.get(a) ?? 0) - (wanted.get(b) ?? 0));
      ids.forEach((id, at) => void place.set(id, at - (ids.length - 1) / 2));
    }
  }

  const widest = Math.max(...rows.map((ids) => ids.length));
  const width = widest * NODE.width + (widest - 1) * GAP.across;
  const nodes = new Map<string, DrawnNode>();
  let y = 0;
  for (const ids of rows) {
    let tallest = 0;
    const span = ids.length * NODE.width + (ids.length - 1) * GAP.across;
    ids.forEach((id, at) => {
      const lines = linesOf(labels.get(id) ?? id);
      const height = lines.length * NODE.line + NODE.padding * 2;
      tallest = Math.max(tallest, height);
      nodes.set(id, {
        id,
        lines,
        height,
        x: (width - span) / 2 + at * (NODE.width + GAP.across),
        y,
      });
    });
    y += tallest + GAP.down;
  }

  const edges = links.flatMap(({ from, to, label }, index): DrawnEdge[] => {
    const start = nodes.get(from);
    const end = nodes.get(to);
    if (!start || !end) return [];
    const key = `${index}:${from}:${to}`;
    const sx = start.x + NODE.width / 2;
    const ex = end.x + NODE.width / 2;
    if (end.y > start.y) {
      const sy = start.y + start.height;
      const bend = Math.max((end.y - sy) / 2, 20);
      const path = `M${sx} ${sy}C${sx} ${sy + bend} ${ex} ${end.y - bend} ${ex} ${end.y}`;
      return [{ key, path, label, x: (sx + ex) / 2, y: (sy + end.y) / 2 }];
    }
    // Back up, or beside: around the right of both.
    const right = Math.max(start.x, end.x) + NODE.width;
    const sy = start.y + start.height / 2;
    const ey = end.y + end.height / 2 + (from === to ? 10 : 0);
    const out = right + 44;
    const path = `M${start.x + NODE.width} ${sy}C${out} ${sy} ${out} ${ey} ${end.x + NODE.width} ${ey}`;
    return [{ key, path, label, x: right + 30, y: (sy + ey) / 2 }];
  });

  return { nodes: [...nodes.values()], edges, width, height: y - GAP.down };
}
