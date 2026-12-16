import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { llmApi } from '../../api/llm';
import { conversationMessagesQuery, refreshConversation } from '../../queries/conversations';

/** A reopened thread follows the persisted run without posting the user's prompt again. */
export function useRemoteTurn(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
  runId: string | null,
) {
  const client = useQueryClient();
  useEffect(() => {
    if (!conversationId || !runId) return;

    const abort = new AbortController();
    const { queryKey } = conversationMessagesQuery(gatewayId, agentId, conversationId);
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    async function observe(thread: string, run: string) {
      try {
        for await (const event of llmApi.followTurn(gatewayId, agentId, run, abort.signal)) {
          if (abort.signal.aborted) return;
          if (event.type === 'text-delta' || event.type === 'steering') {
            refreshTimer ??= setTimeout(() => {
              refreshTimer = undefined;
              void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
            }, 250);
          }
        }
      } catch {
        // Keep observing the advertised run when a temporary outage outlasts one reconnect window.
        if (!abort.signal.aborted) {
          reconnectTimer = setTimeout(() => void observe(thread, run), 1500);
        }
      } finally {
        if (!abort.signal.aborted) void refreshConversation(client, gatewayId, agentId, thread);
      }
    }

    void observe(conversationId, runId);
    return () => {
      abort.abort();
      clearTimeout(refreshTimer);
      clearTimeout(reconnectTimer);
    };
  }, [agentId, client, conversationId, gatewayId, runId]);
}
