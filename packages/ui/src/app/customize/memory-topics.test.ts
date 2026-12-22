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
