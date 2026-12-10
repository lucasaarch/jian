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

export type LogContext = Record<string, unknown>;

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  flush(): void;
}
