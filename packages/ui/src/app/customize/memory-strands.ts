import type { Cloud } from './memory-topics';

// Rendering, picking and the moving light all follow the same 3D polyline.
// Spend fewer vertices per curve on dense maps.
export function strands({ positions, centers, groups, links }: Cloud) {
  const steps = links.length > 80000 ? 1 : links.length > 12000 ? 5 : 16;
  const points = steps === 1 ? positions : new Float32Array((links.length / 2) * (steps + 1) * 3);
  const indices = steps === 1 ? links : new Uint32Array(links.length * steps);
  if (steps > 1) {
    for (let edge = 0; edge < links.length / 2; edge++) {
      const a = links[edge * 2],
        b = links[edge * 2 + 1];
      const source = groups[a],
        target = groups[b];
      const dx = positions[3 * b] - positions[3 * a],
        dy = positions[3 * b + 1] - positions[3 * a + 1];
      const bend = (a < b ? 1 : -1) * 0.075;
      for (let j = 0; j <= steps; j++) {
        const t = j / steps;
        const u = 1 - t;
        const arch = 4 * t * u;
        const vertex = edge * (steps + 1) + j;
        for (let axis = 0; axis < 3; axis++) {
          const line = positions[a * 3 + axis] * u + positions[b * 3 + axis] * t;
          const spine = centers[source * 3 + axis] * u + centers[target * 3 + axis] * t;
          const turn = axis === 0 ? -dy : axis === 1 ? dx : 0;
          points[3 * vertex + axis] =
            line + arch * (turn * bend + (source === target ? 0 : (spine - line) * 0.27));
        }
        if (j) {
          const k = (edge * steps + j - 1) * 2;
          indices[k] = vertex - 1;
          indices[k + 1] = vertex;
        }
      }
    }
  }
  return { points, indices, steps };
}
export type Strands = ReturnType<typeof strands>;

// Distance to the nearest projected segment, in CSS pixels. Nodes win at endpoints.
export function pickStrand(paths: Strands, xy: Float32Array, x: number, y: number) {
  let nearest = -1;
  let best = 25;
  const { indices, steps } = paths;
  for (let i = 0; i < indices.length; i += 2) {
    const a = indices[i] * 3,
      b = indices[i + 1] * 3;
    if (xy[a + 2] <= 0 || xy[b + 2] <= 0) continue;
    const ax = xy[a],
      ay = xy[a + 1],
      bx = xy[b],
      by = xy[b + 1];
    if (
      x < Math.min(ax, bx) - 5 ||
      x > Math.max(ax, bx) + 5 ||
      y < Math.min(ay, by) - 5 ||
      y > Math.max(ay, by) + 5
    )
      continue;
    const dx = bx - ax,
      dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    const d = (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2;
    if (d < best) {
      nearest = Math.floor(i / (steps * 2));
      best = d;
    }
  }
  return nearest;
}
