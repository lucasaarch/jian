import type { MemoryMap } from '@jian/contracts';
import { expect, it } from 'vitest';
import { arrange } from './memory-topics';

it('keeps connected subjects together, places unlinked facts and draws only real links', () => {
  const map: MemoryMap = {
    pending: 0,
    nodes: ['port', 'ship', 'dock', 'orchard', 'apple', 'pear', 'tea'].map((key) => ({
      key,
      title: key,
      kind: 'fact',
      importance: 0.5,
      disputed: false,
    })),
    edges: [
      ['port', 'ship'],
      ['port', 'dock'],
      ['ship', 'dock'],
      ['orchard', 'apple'],
      ['orchard', 'pear'],
      ['apple', 'pear'],
      ['dock', 'orchard'],
    ].map(([source = '', target = '']) => ({ source, target, relation: 'related_to' })),
  };
  const { groups, links, positions } = arrange(map);
  expect(groups[0]).toBe(groups[2]);
  expect(groups[3]).toBe(groups[5]);
  expect(groups[0]).not.toBe(groups[3]);
  expect(positions.length).toBe(3 * map.nodes.length);
  expect(positions.every(Number.isFinite)).toBe(true);
  expect(links.length).toBe(map.edges.length * 2);
  expect(links).not.toContain(6);
});

it('separates types even when the memories are directly connected', () => {
  const nodes: MemoryMap['nodes'] = [
    { key: 'harbor', title: 'Harbor', kind: 'project', importance: 0.5, disputed: false },
    { key: 'morgan', title: 'Morgan', kind: 'person', importance: 0.5, disputed: true },
  ];
  const { groups, links } = arrange({
    nodes,
    pending: 1,
    edges: [{ source: 'morgan', target: 'harbor', relation: 'works_on' }],
  });
  expect(groups[0]).not.toBe(groups[1]);
  expect([...links]).toEqual([1, 0]);
});

it('keeps a lone type close to the hub it belongs to instead of assigning it a distant sector', () => {
  const nodes: MemoryMap['nodes'] = Array.from({ length: 16 }, (_, i) => ({
    key: `key_${i}`,
    title: 'Example',
    kind: i === 0 ? 'project' : i === 15 ? 'preference' : 'person',
    importance: 0.5,
    disputed: false,
  }));
  const map: MemoryMap = {
    nodes,
    pending: 0,
    edges: nodes.slice(1).map((n) => ({ source: 'key_0', target: n.key, relation: 'related_to' })),
  };
  const { positions } = arrange(map);
  const distances = nodes
    .slice(1)
    .map((_, i) =>
      Math.hypot(...positions.slice((i + 1) * 3, (i + 2) * 3).map((x, k) => x - positions[k])),
    );
  const median = [...distances].sort((a, b) => a - b)[7];
  expect(distances.at(-1)).toBeLessThan(2 * median);
  expect(Math.min(...distances)).toBeGreaterThan(0);
  expect(arrange(map).positions).toEqual(positions);
});
