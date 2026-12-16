import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { llmApi } from '../../api/llm';
import { conversationMessagesQuery, refreshConversation } from '../../queries/conversations';
import { useTurnBrowser } from './useTurnBrowser';

/** A reopened thread follows the persisted run without posting the user's prompt again. */
export function useRemoteTurn(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
  runId: string | null,
  composerFocus: number,
  onSteering: (id: string) => void,
) {
  const client = useQueryClient();
  const forBrowserTurn = useTurnBrowser(composerFocus);
  useEffect(() => {
    if (!conversationId || !runId) return;

    const abort = new AbortController();
    const answerBrowser = forBrowserTurn({ gatewayId, agentId, conversationId }, abort.signal);
    const { queryKey } = conversationMessagesQuery(gatewayId, agentId, conversationId);
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    async function observe(thread: string, run: string) {
      try {
        for await (const event of llmApi.followTurn(gatewayId, agentId, run, abort.signal)) {
          if (abort.signal.aborted) return;
          if (event.type === 'browser-request') {
            await answerBrowser?.(event, thread, true);
          }
          if (event.type === 'steering') onSteering(event.id);
          if (
            event.type === 'text-delta' ||
            event.type === 'steering' ||
            event.type === 'tool-call' ||
            event.type === 'tool-result'
          ) {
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
  }, [agentId, client, conversationId, forBrowserTurn, gatewayId, onSteering, runId]);
}
