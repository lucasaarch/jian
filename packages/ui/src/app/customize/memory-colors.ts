import type { MemoryMap } from '@jian/contracts';

export type MemoryTheme = 'dark' | 'light';

const dark = {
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

const light = {
  person: '#087e9d',
  organization: '#385fb7',
  project: '#7750aa',
  concept: '#b23c82',
  fact: '#68717c',
  preference: '#16835e',
  decision: '#946a0c',
  event: '#a84f19',
  commitment: '#b33647',
} satisfies Record<MemoryMap['nodes'][number]['kind'], string>;

export const memoryColors = (theme: MemoryTheme) => (theme === 'light' ? light : dark);
