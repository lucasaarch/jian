/**
 * Signals readers of committed changes and turn events. The tables hold the durable
 * data, so a missed notification only delays a read until the next poll.
 */
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import type { JianTransaction } from '../database.js';
import * as log from '../logger.js';

const gatewayEventChannel = 'jian_gateway_changes';
const reconnectDelayMs = 2_000;

/**
 * PostgreSQL notifications are wake-ups for readers of the durable change feed. LISTEN holds
 * its own connection. After connecting or reconnecting, wake readers so they can fetch changes
 * written before LISTEN committed, when notifications could have been missed.
 */
export function createPostgresNotifications(connectionString: string) {
  const subscribers = new Map<string, Set<() => void>>();
  let listeningClient: Client | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  async function listen() {
    const client = new Client({
      connectionString,
      connectionTimeoutMillis: 5_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    listeningClient = client;

    function disconnect(err?: unknown) {
      if (listeningClient !== client) return;
      listeningClient = undefined;
      if (err) log.warn('PostgreSQL change notifications disconnected', { err });
      void client.end().catch(() => {});
      retry = setTimeout(() => {
        retry = undefined;
        if (subscribers.size) void listen();
      }, reconnectDelayMs);
      retry.unref();
    }

    client.on('error', disconnect);
    client.on('end', disconnect);
    client.on('notification', (message) => {
      if (listeningClient !== client || message.channel !== gatewayEventChannel || !message.payload)
        return;
      for (const wake of subscribers.get(message.payload) ?? []) wake();
    });

    try {
      await client.connect();
      if (listeningClient !== client) return;
      await client.query(`LISTEN ${gatewayEventChannel}`);
      for (const listeners of subscribers.values()) {
        for (const wake of listeners) wake();
      }
    } catch (err) {
      disconnect(err);
    }
  }

  return {
    subscribe(topic: string, wake: () => void) {
      if (closed) return () => {};

      const listeners = subscribers.get(topic) ?? new Set<() => void>();
      listeners.add(wake);
      subscribers.set(topic, listeners);
      if (!listeningClient && !retry) void listen();

      return () => {
        if (listeners.delete(wake) && !listeners.size) subscribers.delete(topic);
      };
    },
    async close() {
      closed = true;
      clearTimeout(retry);
      const client = listeningClient;
      listeningClient = undefined;
      subscribers.clear();
      await client?.end();
    },
  };
}

/** Wake subscribers to a catalog tenant or a turn topic when its transaction commits. */
export async function notifyGatewayReaders(tx: JianTransaction, topic: string) {
  await tx.execute(sql`SELECT pg_notify(${gatewayEventChannel}, ${topic})`);
}

/** Latch notifications received while the stream is reading a page or writing to the client. */
export function createGatewayWakeup(timeoutMs: number) {
  let pending = false;
  let wake: (() => void) | undefined;
  return {
    notify() {
      pending = true;
      wake?.();
    },
    async wait(signal: AbortSignal) {
      if (!pending && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            wake = undefined;
            resolve();
          };
          const timer = setTimeout(finish, timeoutMs).unref();
          wake = finish;
          signal.addEventListener('abort', finish, { once: true });
        });
      }
      const signaled = pending;
      pending = false;
      return signaled;
    },
  };
}
