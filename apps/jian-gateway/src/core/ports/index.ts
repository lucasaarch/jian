export interface DatabaseConnection {
  migrate(): Promise<void>;
  close(): Promise<void>;
}

export interface JianHttpServer {
  start(): Promise<void>;
  stop(signal: NodeJS.Signals): Promise<void>;
}

export interface PerformanceMonitor {
  start(): void;
  stop(): void;
}

export interface StoppableGateway {
  stop(signal: NodeJS.Signals): Promise<void>;
}
