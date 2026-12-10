import { Client } from 'pg';
import type { Logger } from '../../core/ports/index.js';

const CHANNEL = 'jian_gateway_changes';
const RECONNECT_DELAY_MS = 2_000;

export class PostgresEventNotifications {
  private readonly subscribers = new Map<string, Set<() => void>>();
  private client: Client | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(
    private readonly connectionString: string,
    private readonly logger: Logger,
  ) {}

  subscribe(tenantId: string, wake: () => void): () => void {
    const subscribers = this.subscribers.get(tenantId) ?? new Set();
    subscribers.add(wake);
    this.subscribers.set(tenantId, subscribers);
    if (!this.client && !this.retry && !this.closed) void this.listen();
    return () => {
      if (subscribers.delete(wake) && !subscribers.size) this.subscribers.delete(tenantId);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retry);
    const client = this.client;
    this.client = undefined;
    this.subscribers.clear();
    await client?.end();
  }

  private async listen(): Promise<void> {
    const client = new Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 5_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    this.client = client;
    const disconnect = (err?: unknown) => {
      if (this.client !== client) return;
      this.client = undefined;
      if (err) this.logger.warn('PostgreSQL change notifications disconnected', { err });
      void client.end().catch(() => {});
      if (this.closed) return;
      this.retry = setTimeout(() => {
        this.retry = undefined;
        if (this.subscribers.size) void this.listen();
      }, RECONNECT_DELAY_MS);
      this.retry.unref();
    };

    client.on('error', disconnect);
    client.on('end', disconnect);
    client.on('notification', (message) => {
      if (message.channel !== CHANNEL || !message.payload) return;
      for (const wake of this.subscribers.get(message.payload) ?? []) wake();
    });

    try {
      await client.connect();
      if (this.client !== client) return;
      await client.query(`LISTEN ${CHANNEL}`);
      // Readers may have queried before LISTEN committed or while the connection was down.
      for (const subscribers of this.subscribers.values()) {
        for (const wake of subscribers) wake();
      }
    } catch (err) {
      disconnect(err);
    }
  }
}
