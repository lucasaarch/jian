import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useEventStream } from './stream';

const { events } = vi.hoisted(() => ({ events: vi.fn() }));
vi.mock('./client', () => ({ panelApi: () => ({ events }) }));

function Listen() {
  useEventStream('profile');
  return null;
}

it('opens no stream while offline and restores it once per reconnection', async () => {
  const opened: AbortSignal[] = [];
  events.mockImplementation(
    (_profile, _after, _receive, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        opened.push(signal);
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Listen />
        </QueryClientProvider>,
      );
    });
    expect(opened).toHaveLength(0);

    onlineManager.setOnline(true);
    expect(opened).toHaveLength(1);
    onlineManager.setOnline(false);
    expect(opened[0]?.aborted).toBe(true);
    onlineManager.setOnline(true);
    await Promise.resolve();
    expect(opened).toHaveLength(2);
    expect(opened[1]?.aborted).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    onlineManager.setOnline(wasOnline);
  }
  expect(opened[1]?.aborted).toBe(true);
});
