import type {
  ListConversationsResponse,
  LlmStreamEvent,
  StreamConversationData,
} from '@jian/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { llmApi } from '../../api/llm';
import { reconnectingStatus } from '../../lib/chat/activity';
import { conversationsQuery, refreshConversation } from '../../queries/conversations';
import { markConversationRead } from '../../stores/conversationReadStore';
import { useTurnActivityStore } from '../../stores/turnActivityStore';
import { useTurnBrowser } from './useTurnBrowser';

export function useConversationTurn(composerFocus: number) {
  const client = useQueryClient();
  const forBrowserTurn = useTurnBrowser(composerFocus);
  const active = useRef<(() => void) | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Changing pages detaches the view. Only an explicit Stop cancels the turn.
    };
  }, []);

  async function send(
    gatewayId: string,
    agentId: string,
    input: StreamConversationData['body'],
    onEvent: (event: LlmStreamEvent) => string,
    onReconnect?: () => void,
    onStopFailure?: () => void,
  ) {
    // Reading a local attachment can finish after its conversation has closed.
    if (!mounted.current) throw new DOMException('The conversation was closed.', 'AbortError');
    if (active.current) throw new Error('Wait for the current turn to finish.');

    const activity = useTurnActivityStore.getState();
    const abort = new AbortController();
    const requestId = input.tools?.length ? undefined : (input.requestId ?? crypto.randomUUID());
    let cancelling = false;
    function stop() {
      if (cancelling) return;
      if (!requestId) return abort.abort();

      cancelling = true;
      void llmApi.cancelTurn(gatewayId, agentId, requestId).then(
        () => abort.abort(),
        () => {
          cancelling = false;
          if (mounted.current) onStopFailure?.();
        },
      );
    }

    const key = activity.begin(gatewayId, agentId, input.conversationId ?? null, stop);
    if (!key) throw new Error('A turn is already running for this conversation.');
    if (input.conversationId) {
      const { queryKey } = conversationsQuery(gatewayId, agentId);
      const thread = client
        .getQueryData<ListConversationsResponse>(queryKey)
        ?.find(({ id }) => id === input.conversationId);
      markConversationRead({ gatewayId, agentId, conversationId: input.conversationId }, thread);
    }

    const answerBrowser = forBrowserTurn(
      { gatewayId, agentId, conversationId: input.conversationId ?? null },
      abort.signal,
    );
    active.current = stop;
    let conversationId: string | undefined;
    try {
      for await (const event of llmApi.streamConversation(
        gatewayId,
        agentId,
        { ...input, requestId, ...(answerBrowser ? { inspectorBrowser: true } : {}) },
        abort.signal,
        () => {
          activity.reportStatus(key, reconnectingStatus);
          onReconnect?.();
        },
      )) {
        abort.signal.throwIfAborted();
        if (event.type === 'conversation') {
          conversationId = event.conversationId;
          activity.attachConversation(key, conversationId);
        }
        if (event.type === 'browser-request') {
          await answerBrowser?.(event, conversationId);
          continue;
        }
        activity.reportStatus(key, onEvent(event));
        if (event.type === 'error') throw new Error(event.error);
      }
    } finally {
      active.current = null;
      activity.end(key);
      if (conversationId) void refreshConversation(client, gatewayId, agentId, conversationId);
    }

    return conversationId;
  }

  return {
    send,
    isMounted: () => mounted.current,
    cancel: () => active.current?.(),
  };
}
