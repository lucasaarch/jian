import type { MemoryMap } from '@jian/contracts';

function hash(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return (Math.imul(h ^ (h >>> 16), 2246822519) >>> 0) / 4294967296;
}

type Point = { x: number; y: number; z: number };
const origin = (): Point => ({ x: 0, y: 0, z: 0 });

// The worker settles the graph once. No simulation runs while the owner reads or rotates it.
export function settle(nodes: MemoryMap['nodes'], neighbors: number[][], labels: number[]) {
  const count = nodes.length;
  const radius = Math.cbrt(count) * 0.51;
  const kinds = new Map<string, Point>();
  const communities = new Map<number, Point>();
  const bodies = nodes.map((node, i) => {
    const angle = hash(node.key) * Math.PI * 2;
    const z = hash(`depth:${node.key}`) * 1.8 - 0.9;
    const r = radius * Math.sqrt(1 - z * z) * Math.cbrt(hash(`radius:${node.key}`));
    const kind = kinds.get(node.kind) ?? origin();
    kinds.set(node.kind, kind);
    const topic = communities.get(labels[i]) ?? origin();
    communities.set(labels[i], topic);
    return {
      x: r * Math.cos(angle),
      y: r * Math.sin(angle),
      z: z * radius,
      kind,
      topic,
      dx: 0,
      dy: 0,
      dz: 0,
      degree: neighbors[i].length,
    };
  });
  const centers = [...kinds.values(), ...communities.values()];
  const size = new Map<Point, number>();
  for (const { kind, topic } of bodies) {
    size.set(kind, (size.get(kind) ?? 0) + 1);
    size.set(topic, (size.get(topic) ?? 0) + 1);
  }
  // A short-range repulsion caps the space occupied by leaves. On large graphs
  // only adjacent cells can interact, avoiding a quadratic pass over the map.
  const reach = 1.1;
  const grid = new Map<number, number[]>();
  const cell = (x: number, y: number, z: number) => x + 2048 * (y + 2048 * z);
  const rounds = count < 400 ? 96 : count < 3000 ? 48 : 24;
  for (let step = 0; step < rounds; step++) {
    const cooling = 1 - step / rounds;
    for (const c of centers) c.x = c.y = c.z = 0;
    for (const p of bodies) {
      for (const c of [p.kind, p.topic]) {
        c.x += p.x;
        c.y += p.y;
        c.z += p.z;
      }
    }
    for (const c of centers) {
      const n = size.get(c) ?? 1;
      c.x /= n;
      c.y /= n;
      c.z /= n;
    }
    grid.clear();
    for (let i = 0; i < count; i++) {
      const p = bodies[i];
      // Keep color families recognizable without reserving a distant sector for a singleton.
      const cohesion = p.degree ? 0.026 : 0.055;
      const gravity = (p.degree ? 0.013 : 0.035) / Math.max(1, radius);
      p.dx = -p.x * gravity + (p.kind.x - p.x) * cohesion + (p.topic.x - p.x) * 0.047;
      p.dy = -p.y * gravity * 1.45 + (p.kind.y - p.y) * cohesion + (p.topic.y - p.y) * 0.047;
      p.dz = -p.z * gravity * 1.9 + (p.kind.z - p.z) * cohesion + (p.topic.z - p.z) * 0.047;
      for (const j of neighbors[i]) {
        const q = bodies[j];
        const x = q.x - p.x,
          y = q.y - p.y,
          z = q.z - p.z;
        const d = Math.sqrt(x * x + y * y + z * z) + 0.00001;
        const force = (0.22 * (d - 0.52)) / (d * Math.sqrt(p.degree));
        p.dx += x * force;
        p.dy += y * force;
        p.dz += z * force;
      }
      const ix = Math.floor(p.x / reach),
        iy = Math.floor(p.y / reach),
        iz = Math.floor(p.z / reach);
      for (let x = ix - 1; x <= ix + 1; x++)
        for (let y = iy - 1; y <= iy + 1; y++)
          for (let z = iz - 1; z <= iz + 1; z++) {
            const bucket = grid.get(cell(x, y, z));
            if (!bucket) continue;
            for (const j of bucket) {
              const q = bodies[j];
              const dx = p.x - q.x,
                dy = p.y - q.y,
                dz = p.z - q.z;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 >= reach * reach) continue;
              const d = Math.sqrt(d2) + 0.00001;
              const push = (0.23 * (reach - d) ** 2) / d;
              p.dx += dx * push;
              p.dy += dy * push;
              p.dz += dz * push;
              q.dx -= dx * push;
              q.dy -= dy * push;
              q.dz -= dz * push;
            }
          }
      const key = cell(ix, iy, iz);
      const bucket = grid.get(key);
      if (bucket) bucket.push(i);
      else grid.set(key, [i]);
    }
    // Preserve depth but separate points that would eclipse one another at the opening angle.
    if (count <= 300) {
      for (let i = 0; i < count; i++) {
        const p = bodies[i];
        for (let j = 0; j < i; j++) {
          const q = bodies[j];
          const x = p.x - q.x,
            y = p.y - q.y;
          const d = Math.sqrt(x * x + y * y) + 0.00001;
          if (d >= 0.36) continue;
          const f = (0.19 * (0.36 - d)) / d;
          p.dx += x * f;
          p.dy += y * f;
          q.dx -= x * f;
          q.dy -= y * f;
        }
      }
    }
    for (const p of bodies) {
      const scale =
        Math.min(1, 0.16 / Math.sqrt(p.dx * p.dx + p.dy * p.dy + p.dz * p.dz + 1e-8)) * cooling;
      p.x += p.dx * scale;
      p.y += p.dy * scale;
      p.z += p.dz * scale;
    }
  }
  const positions = new Float32Array(count * 3);
  bodies.forEach((p, i) => {
    positions.set([p.x * 1.3, p.y, p.z * 0.85], i * 3);
  });
  return positions;
}
