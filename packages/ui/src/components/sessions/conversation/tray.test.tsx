import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import type { Run } from '../../../lib/api';
import { Tray } from './tray';

it('remembers a dismissed cancellation when reopening the chat but shows a later cancellation', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement('div');
  const root = createRoot(element);
  const run: Run = {
    id: 'first-cancellation',
    profileId: 'profile',
    sessionId: 'session',
    requestKey: 'request',
    input: 'Review notes',
    status: 'cancelled',
    createdAt: '2026-10-30T00:00:00Z',
    updatedAt: '2026-10-30T00:01:00Z',
  };
  const show = (id: string) =>
    act(async () =>
      root.render(
        <Tray
          run={{ ...run, id }}
          loading={false}
          error=""
          behind={false}
          toolsUnread={false}
          deciding={false}
          onReload={() => {}}
          onRetry={() => {}}
        />,
      ),
    );
  try {
    await show(run.id);
    expect(element.textContent).toContain('The run was cancelled');
    await act(async () =>
      element.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')?.click(),
    );
    await act(async () => root.render(null));
    await show(run.id);
    expect(element.querySelector('[role="status"]')).toBeNull();
    await show('second-cancellation');
    expect(element.textContent).toContain('The run was cancelled');
  } finally {
    await act(async () => root.unmount());
  }
});
