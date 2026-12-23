import { expect, it } from 'vitest';
import { highlights, neighborhood } from './memory-light';
import { pickStrand, strands } from './memory-strands';

it('lights incoming and outgoing neighbors, or just the two endpoints of a hovered link', () => {
  const links = new Uint32Array([0, 1, 1, 2, 2, 3]);
  expect(neighborhood(links, 1, -1)).toEqual({ nodes: new Set([0, 1, 2]), edges: [0, 1] });
  expect(neighborhood(links, -1, 1)).toEqual({ nodes: new Set([1, 2]), edges: [1] });
  expect(neighborhood(links, 4, -1)).toEqual({ nodes: new Set([4]), edges: [] });
});

it('picks the visible curve rather than its chord and ignores paths behind the camera', () => {
  const positions = new Float32Array([0, 0, 1, 200, 0, 1]);
  const paths = strands({
    positions,
    centers: positions,
    groups: new Uint32Array([0, 1]),
    degree: new Uint32Array([1, 1]),
    links: new Uint32Array([0, 1]),
  });
  expect(pickStrand(paths, paths.points, 100, 15)).toBe(0);
  expect(pickStrand(paths, paths.points, 100, 0)).toBe(-1);
  const hidden = paths.points.map((x, i) => (i % 3 === 2 ? -1 : x));
  expect(pickStrand(paths, hidden, 100, 15)).toBe(-1);
});

it('crossfades a selection and hover without flashing the background, even on reversal', () => {
  const blend = highlights(new Uint32Array([0, 1, 2, 3]));
  const frame = (time: number, node: number) => {
    const { layers, opacity } = blend(time, false, node, -1);
    expect(opacity).toBeCloseTo(1);
    return layers.find((layer) => layer.node === 2)?.fade ?? 0;
  };
  blend(0, false, 0, -1);
  frame(1000, 0);
  expect(frame(1100, 2)).toBe(0);
  const partial = frame(1160, 2);
  expect(partial).toBeGreaterThan(0);
  expect(partial).toBeLessThan(1);
  expect(frame(1170, 0)).toBeCloseTo(partial);
  expect(frame(1240, 0)).toBeLessThan(partial);
  expect(frame(1400, 0)).toBe(0);
});

it('respects reduced motion when moving from a selected memory to a link', () => {
  const blend = highlights(new Uint32Array([0, 1, 2, 3]));
  blend(0, true, 0, -1);
  const frame = blend(10, true, -1, 1);
  expect(frame.animating).toBe(false);
  expect(frame.layers.map(({ edges, fade }) => ({ edges, fade }))).toEqual([
    { edges: [1], fade: 1 },
  ]);
});
