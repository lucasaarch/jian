import * as log from '#gateway/logger.js';
import type { StoppableGateway } from './ports/index.js';

export class GracefulShutdown {
  private shutdownPromise: Promise<void> | undefined;

  constructor(private readonly gateway: StoppableGateway) {}

  shutdown(signal: NodeJS.Signals): Promise<void> {
    this.shutdownPromise ??= this.gateway.stop(signal).catch((error: unknown) => {
      log.error('Failed to shut down Jian Gateway', { signal, err: error });
      process.exitCode = 1;
    });
    return this.shutdownPromise;
  }
}
