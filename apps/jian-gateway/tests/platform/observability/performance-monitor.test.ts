import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogContext, Logger } from '../../../src/core/ports/index.js';
import { JianPerformanceMonitor } from '../../../src/platform/observability/jian-performance-monitor.js';

describe('JianPerformanceMonitor', () => {
  afterEach(() => vi.useRealTimers());

  it('logs event-loop and memory measurements periodically, then stops sampling', async () => {
    vi.useFakeTimers();
    const samples: LogContext[] = [];
    const logger: Logger = {
      debug: () => {},
      info: (_message, context) => samples.push(context ?? {}),
      warn: () => {},
      error: () => {},
      flush: () => {},
    };
    const monitor = new JianPerformanceMonitor({ logger });

    monitor.start();
    expect(samples).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({
      intervalMs: 60_000,
      eventLoopDelayP50Ms: expect.any(Number),
      eventLoopDelayP95Ms: expect.any(Number),
      eventLoopDelayP99Ms: expect.any(Number),
      eventLoopUtilization: expect.any(Number),
      memoryRssBytes: expect.any(Number),
      memoryHeapUsedBytes: expect.any(Number),
    });
    expect(samples[0]?.eventLoopUtilization).toBeGreaterThanOrEqual(0);
    expect(samples[0]?.eventLoopUtilization).toBeLessThanOrEqual(1);
    expect(samples[0]?.memoryRssBytes).toBeGreaterThan(0);

    monitor.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(samples).toHaveLength(1);
  });
});
