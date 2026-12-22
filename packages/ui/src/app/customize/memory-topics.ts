import type { MemoryMap } from '@jian/contracts';

export type Cloud = {
  positions: Float32Array;
  centers: Float32Array;
  groups: Uint32Array;
  degree: Uint32Array;
  links: Uint32Array;
};

function hash(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return (Math.imul(h ^ (h >>> 16), 2246822519) >>> 0) / 4294967296;
}

// Local community moves favor actual links, penalizing large groups so a single
// shared contact doesn't pull every subject into one ball. Bounded O(V+E) passes.
export function arrange({ nodes, edges }: MemoryMap): Cloud {
  const ids = new Map(nodes.map((n, i) => [n.key, i]));
  const neighbors = nodes.map(() => [] as number[]);
  const links = new Uint32Array(edges.length * 2);
  let end = 0;
  for (const e of edges) {
    const a = ids.get(e.source),
      b = ids.get(e.target);
    if (a === undefined || b === undefined || a === b) continue;
    links[end++] = a;
    links[end++] = b;
    neighbors[a]?.push(b);
    neighbors[b]?.push(a);
  }
  const degree = Uint32Array.from(neighbors, (list) => list.length);
  const labels = nodes.map((_, i) => i);
  const volume = degree.slice();
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const [i, list] of neighbors.entries()) {
      const current = labels[i] ?? i;
      if (!list.length) continue;
      volume[current] = (volume[current] ?? 0) - list.length;
      const votes = new Map<number, number>();
      for (const j of list) {
        const group = labels[j] ?? j;
        votes.set(group, (votes.get(group) ?? 0) + 1);
      }
      let best = current,
        highest = 0;
      for (const [candidate, count] of votes) {
        const score = count - (list.length * (volume[candidate] ?? 0)) / end;
        if (score > highest || (score === highest && candidate === current)) {
          best = candidate;
          highest = score;
        }
      }
      volume[best] = (volume[best] ?? 0) + list.length;
      labels[i] = best;
      if (best !== current) changed = true;
    }
    if (!changed) break;
  }
  // Separate types first. Within each color, keep connected topics close together.
  const kinds = new Map<string, Map<number, number[]>>();
  nodes.forEach((node, i) => {
    const topics = kinds.get(node.kind) ?? new Map<number, number[]>();
    const topic = degree[i] ? (labels[i] ?? i) : -1;
    const list = topics.get(topic) ?? [];
    list.push(i);
    topics.set(topic, list);
    kinds.set(node.kind, topics);
  });
  const sets = [...kinds.values()]
    .map((topics) => {
      const lists = [...topics.values()].sort((a, b) => b.length - a.length);
      return { lists, count: lists.reduce((total, list) => total + list.length, 0) };
    })
    .sort((a, b) => b.count - a.count);
  const centered = sets.length >= 5;
  const outer = sets.length - Number(centered);
  const centers = new Float32Array(labels.length * 3);
  const groups = new Uint32Array(nodes.length);
  const positions = new Float32Array(nodes.length * 3);
  const golden = Math.PI * (3 - Math.sqrt(5));
  let group = 0;
  sets.forEach(({ lists, count }, k) => {
    const theta = (2 * Math.PI * k) / outer + 0.12;
    const distance =
      outer === 1 || (centered && k === 0)
        ? 0
        : Math.max(centered ? 2.6 : 1.65, 1.17 / Math.sin(Math.PI / outer));
    const x = distance * Math.cos(theta) * 1.18;
    const y = distance * Math.sin(theta);
    const z = distance * Math.sin(2 * theta + 0.4) * 0.43;
    lists.forEach((list, t) => {
      const angle = t * golden + k;
      const d = lists.length === 1 ? 0 : 0.86 * Math.sqrt((t + 0.2) / lists.length);
      const cx = x + d * Math.cos(angle),
        cy = y + d * Math.sin(angle),
        cz = z + d * Math.sin(angle * 1.6) * 0.6;
      centers.set([cx, cy, cz], group * 3);
      const extent = lists.length === 1 ? 1.04 : 0.64 * Math.cbrt(list.length / count);
      list.sort((a, b) => (degree[b] ?? 0) - (degree[a] ?? 0));
      list.forEach((i, j) => {
        groups[i] = group;
        const phi = golden * j + group;
        const height = hash(nodes[i]?.key ?? '') * 1.85 - 0.925;
        const r = list.length === 1 ? 0 : extent * Math.cbrt((j + 0.5) / list.length);
        const radial = r * Math.sqrt(1 - height * height);
        positions.set(
          [cx + radial * Math.cos(phi), cy + radial * Math.sin(phi), cz + r * height],
          i * 3,
        );
      });
      group++;
    });
  });
  return {
    positions,
    groups,
    centers: centers.slice(0, group * 3),
    degree,
    links: links.subarray(0, end),
  };
}
