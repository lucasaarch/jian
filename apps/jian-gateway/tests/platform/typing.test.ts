import { expect, it, vi } from 'vitest';
import { maintainTyping } from '../../src/platform/channels/typing.js';

it('renews typing during a long turn and stays paused after cancellation', async () => {
  vi.useFakeTimers();
  try {
    const turn = new AbortController();
    let status = 'idle';
    maintainTyping(
      turn.signal,
      async () => {
        status = 'typing';
      },
      async () => {
        status = 'paused';
      },
    );
    expect(status).toBe('typing');
    status = 'expired';
    await vi.advanceTimersByTimeAsync(5000);
    expect(status).toBe('typing');
    turn.abort();
    await vi.advanceTimersByTimeAsync(10000);
    expect(status).toBe('paused');
  } finally {
    vi.useRealTimers();
  }
});
