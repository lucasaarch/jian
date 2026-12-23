import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { retryPace } from '../api/retry-pace';
import { publish } from '../events';
import { useReconnect } from '../stores/reconnect';
import { panelApi } from './client';
import { staleOf, staleReads } from './stale-events';

/**
 * The wait before a dropped stream is opened again, in ms. Short, because a contact request or an
 * answer waits on it; a gateway that refuses the stream is asked less often (`retry-pace.ts`).
 */
const AGAIN = { firstMs: 1_000, mostMs: 5_000 };

/**
 * Follows the selected profile's event stream, even while a workspace page is open. A contact request
 * must reach the owner without a reload, so a dropped stream is reopened from the last event
 * seen. Events arrive in bursts as a turn moves; each key is read once per burst, or less often
 * while a turn works when the read is costly (`stale-events.ts`).
 */
export function useEventStream(profileId: string | undefined) {
  const client = useQueryClient();
  const connection = useReconnect((state) => state.connection);

  // Asked to reconnect: what was missed while the stream was down is read again.
  useEffect(() => {
    if (connection > 0) void client.invalidateQueries();
  }, [connection, client]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new connection the owner asked for opens the stream again.
  useEffect(() => {
    if (!profileId) return;
    let active: AbortController | undefined;
    // Unknown until the stream's first event: an opening is from now, not the whole feed.
    let cursor: number | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    const pace = retryPace(AGAIN);

    const staleFor = staleOf(profileId);
    const reads = staleReads(client);

    const listen = async () => {
      reconnect = undefined;
      if (!onlineManager.isOnline() || active) return;
      const controller = new AbortController();
      active = controller;
      let failure: unknown;
      pace.began();
      try {
        await panelApi().events(
          profileId,
          cursor,
          (event) => {
            if (active !== controller) return;
            cursor = event.id;
            reads.tell(staleFor(event));
            publish(event);
          },
          controller.signal,
        );
      } catch (error) {
        // A stream ends on shutdown, on a lost network or when the session expires.
        failure = error;
      }

      if (active !== controller) return;
      active = undefined;
      if (onlineManager.isOnline()) reconnect = setTimeout(() => void listen(), pace.lost(failure));
    };

    const pause = () => {
      clearTimeout(reconnect);
      reconnect = undefined;
      const controller = active;
      active = undefined;
      controller?.abort();
    };
    // Keep the last event id while the host restarts the gateway. Open one connection as
    // soon as it is reachable again, without waiting for the normal retry timer.
    const stopWatching = onlineManager.subscribe((online) => {
      pause();
      if (online) void listen();
    });
    void listen();

    return () => {
      stopWatching();
      pause();
      reads.stop();
    };
  }, [client, profileId, connection]);
}
