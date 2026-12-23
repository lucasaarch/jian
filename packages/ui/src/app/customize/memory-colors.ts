import type { MemoryMap } from '@jian/contracts';

export const memoryColors = {
  person: '#55defb',
  organization: '#739afa',
  project: '#b692ff',
  concept: '#fa83ca',
  fact: '#e1e8f2',
  preference: '#65edbb',
  decision: '#ffd65e',
  event: '#ff9955',
  commitment: '#ff5c71',
} satisfies Record<MemoryMap['nodes'][number]['kind'], string>;
