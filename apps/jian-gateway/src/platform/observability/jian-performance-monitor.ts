import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { Logger, PerformanceMonitor } from '../../core/ports/index.js';

const sampleIntervalMs = 60_000;
const eventLoopResolutionMs = 20;
const nanosecondsPerMillisecond = 1_000_000;

function toMilliseconds(nanoseconds: number): number {
  return Number.isFinite(nanoseconds) ? nanoseconds / nanosecondsPerMillisecond : 0;
}

export class JianPerformanceMonitor implements PerformanceMonitor {
  constructor({ logger }: { logger: Logger }) {
    this.logger = logger;
  }

  private readonly logger: Logger;
  private readonly eventLoopDelay = monitorEventLoopDelay({ resolution: eventLoopResolutionMs });
  private sampleTimer: NodeJS.Timeout | undefined;
  private previousUtilization = performance.eventLoopUtilization();

  start(): void {
    if (this.sampleTimer) return;

    this.eventLoopDelay.enable();
    this.previousUtilization = performance.eventLoopUtilization();
    this.sampleTimer = setInterval(() => this.logSample(), sampleIntervalMs);
    this.sampleTimer.unref();
  }

  stop(): void {
    if (this.sampleTimer) clearInterval(this.sampleTimer);
    this.sampleTimer = undefined;
    this.eventLoopDelay.disable();
  }

  private logSample(): void {
    const currentUtilization = performance.eventLoopUtilization();
    const eventLoopUtilization = performance.eventLoopUtilization(
      currentUtilization,
      this.previousUtilization,
    ).utilization;
    this.previousUtilization = currentUtilization;
    const memory = process.memoryUsage();

    this.logger.info('Gateway performance sample', {
      intervalMs: sampleIntervalMs,
      eventLoopDelayP50Ms: toMilliseconds(this.eventLoopDelay.percentile(50)),
      eventLoopDelayP95Ms: toMilliseconds(this.eventLoopDelay.percentile(95)),
      eventLoopDelayP99Ms: toMilliseconds(this.eventLoopDelay.percentile(99)),
      eventLoopUtilization,
      memoryRssBytes: memory.rss,
      memoryHeapUsedBytes: memory.heapUsed,
      memoryExternalBytes: memory.external,
      memoryArrayBuffersBytes: memory.arrayBuffers,
    });

    this.eventLoopDelay.reset();
  }
}
