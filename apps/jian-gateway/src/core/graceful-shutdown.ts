import type { Logger, StoppableGateway } from './ports/index.js';

export class GracefulShutdown {
  private shutdownPromise: Promise<void> | undefined;

  constructor(
    private readonly gateway: StoppableGateway,
    private readonly logger: Logger,
  ) {}

  shutdown(signal: NodeJS.Signals): Promise<void> {
    this.shutdownPromise ??= this.gateway
      .stop(signal)
      .catch((error: unknown) => {
        this.logger.error('Failed to shut down Jian Gateway', { signal, err: error });
        process.exitCode = 1;
      })
      .finally(() => this.logger.flush());
    return this.shutdownPromise;
  }
}
