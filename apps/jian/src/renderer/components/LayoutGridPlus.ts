import { createLucideIcon } from 'lucide-react';

/**
 * Lucide's `layout-grid-plus`, copied from lucide-static 1.88.0 (ISC): lucide-react 0.577 has no
 * such icon. shortcut: a copy of one icon, drop it for the import once lucide-react is 1.x.
 */
export const LayoutGridPlus = createLucideIcon('layout-grid-plus', [
  ['path', { d: 'M15 18h6', key: 'layout-grid-plus-h' }],
  ['path', { d: 'M18 15v6', key: 'layout-grid-plus-v' }],
  ['rect', { x: '14', y: '3', width: '7', height: '7', rx: '1', key: 'layout-grid-plus-a' }],
  ['rect', { x: '3', y: '14', width: '7', height: '7', rx: '1', key: 'layout-grid-plus-b' }],
  ['rect', { x: '3', y: '3', width: '7', height: '7', rx: '1', key: 'layout-grid-plus-c' }],
]);
