import type { Logger, StoppableGateway } from './ports/index.js';

export class GracefulShutdown {
  private shutdownPromise: Promise<void> | undefined;

  constructor(
    private readonly gateway: StoppableGateway,
    private readonly logger: Logger,
  ) {}

  install(): void {
    process.once('SIGINT', this.onSignal);
    process.once('SIGTERM', this.onSignal);
  }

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

  private readonly onSignal = (signal: NodeJS.Signals): void => {
    void this.shutdown(signal);
  };
}
