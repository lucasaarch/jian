import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LearningReview } from './learning-review';

vi.mock('../lib/query/agent', () => ({
  useSessions: () => [
    { id: 'work', channel: 'gateway', title: 'Weekly report' },
    { id: 'chat', profileId: 'a', channel: 'whatsapp', title: 'WhatsApp · Old name' },
  ],
  useContacts: () => [{ profileId: 'a', sessionId: 'chat', displayName: 'Robin' }],
  useProjects: () => [],
  useAgents: () => [],
}));

it('uses current conversation and contact names even for sources that only carry IDs', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const openSession = vi.fn();
  const at = '2026-12-01T12:00:00Z';
  const review = {
    id: 'review',
    status: 'completed',
    createdAt: at,
    model: null,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    durationMs: 0,
    items: { turns: 3, skills: 0, memories: 0 },
    pending: 0,
    memoryConflicts: 0,
    followUps: [
      {
        item: 'run:first',
        kind: 'turn',
        name: 'Weekly report',
        progress: 'unread',
        state: 'completed',
      } as const,
    ],
    changes: [],
    proposals: [],
    sources: [
      { runId: 'first', sessionId: 'work' },
      { runId: 'second', sessionId: 'chat', title: 'Old name', startedAt: at },
      { runId: 'third', sessionId: 'other', title: 'Earlier discussion', startedAt: at },
    ],
  };
  try {
    act(() => root.render(<LearningReview review={review} openSession={openSession} />));
    act(() => host.querySelector('button')?.click());
    expect(host.textContent).toContain('Completed later');
    expect(host.textContent).toContain(
      'Not read in this run. Completed in a later review. No action needed.',
    );
    const links = [...host.querySelectorAll<HTMLButtonElement>('section button')];
    expect(links.map((link) => link.textContent)).toEqual(
      expect.arrayContaining(['Weekly report', 'Robin', 'Earlier discussion']),
    );
    links.find((link) => link.textContent === 'Weekly report')?.click();
    expect(openSession).toHaveBeenCalledWith('work');
  } finally {
    act(() => root.unmount());
  }
});
