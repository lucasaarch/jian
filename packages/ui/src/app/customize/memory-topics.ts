import type { MemoryMap } from '@jian/contracts';

import { settle } from './memory-forces';

export type Cloud = {
  positions: Float32Array;
  centers: Float32Array;
  groups: Uint32Array;
  degree: Uint32Array;
  links: Uint32Array;
};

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
  const positions = settle(nodes, neighbors, labels);
  const groups = new Uint32Array(nodes.length);
  const idsByTopic = new Map<string, number>();
  const centers = new Float32Array(positions.length);
  const counts = new Uint32Array(nodes.length);
  nodes.forEach((node, i) => {
    const topic = `${node.kind}/${degree[i] ? labels[i] : i}`;
    const group = idsByTopic.get(topic) ?? idsByTopic.size;
    idsByTopic.set(topic, group);
    groups[i] = group;
    counts[group]++;
    for (let axis = 0; axis < 3; axis++) centers[3 * group + axis] += positions[3 * i + axis];
  });
  for (let i = 0; i < idsByTopic.size * 3; i++) centers[i] /= counts[Math.floor(i / 3)];
  return {
    positions,
    groups,
    centers: centers.slice(0, idsByTopic.size * 3),
    degree,
    links: links.subarray(0, end),
  };
}
