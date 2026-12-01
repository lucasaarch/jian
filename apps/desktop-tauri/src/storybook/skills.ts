import type { SkillView } from '@jian/protocol';

export const skill = (extra: Partial<SkillView> = {}): SkillView => ({
  name: 'weekly-report',
  description: 'Use when asked for the weekly report.',
  instructions: '# Weekly report\n\nStart from the numbers.',
  origin: { kind: 'user' },
  version: 2,
  requiresTools: [],
  canManage: true,
  available: true,
  license: null,
  createdBy: 'owner-synthetic',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  ...extra,
});

export const imported = (extra: Partial<SkillView> = {}): SkillView =>
  skill({
    name: 'changelog',
    description: 'Use when a release is written up.',
    origin: { kind: 'github', repo: 'example/skills', path: 'changelog', gitRef: 'main' },
    ...extra,
  });

export const builtin = (extra: Partial<SkillView> = {}): SkillView =>
  skill({
    name: 'about-jian',
    description: 'Use when asked what Jian is.',
    origin: { kind: 'builtin' },
    version: 0,
    canManage: false,
    createdBy: null,
    createdAt: null,
    updatedAt: null,
    ...extra,
  });
