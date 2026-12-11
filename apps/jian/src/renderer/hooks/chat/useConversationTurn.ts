import type {
  ListConversationsResponse,
  LlmStreamEvent,
  StreamConversationData,
} from '@jian/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { llmApi } from '../../api/llm';
import { conversationsQuery, refreshConversation } from '../../queries/conversations';
import { markConversationRead } from '../../stores/conversationReadStore';
import { useTurnActivityStore } from '../../stores/turnActivityStore';

export function useConversationTurn() {
  const client = useQueryClient();
  const active = useRef<AbortController | null>(null);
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
    onEvent: (event: LlmStreamEvent) => void,
    onReconnect?: () => void,
  ) {
    // Reading a local attachment can finish after its conversation has closed.
    if (!mounted.current) throw new DOMException('The conversation was closed.', 'AbortError');
    if (active.current) throw new Error('Wait for the current turn to finish.');

    const activity = useTurnActivityStore.getState();
    const abort = new AbortController();
    const key = activity.begin(gatewayId, agentId, input.conversationId ?? null, () =>
      abort.abort(),
    );
    if (!key) throw new Error('A turn is already running for this conversation.');
    if (input.conversationId) {
      const { queryKey } = conversationsQuery(gatewayId, agentId);
      const thread = client
        .getQueryData<ListConversationsResponse>(queryKey)
        ?.find(({ id }) => id === input.conversationId);
      markConversationRead({ gatewayId, agentId, conversationId: input.conversationId }, thread);
    }

    active.current = abort;
    let conversationId: string | undefined;
    try {
      for await (const event of llmApi.streamConversation(
        gatewayId,
        agentId,
        input,
        abort.signal,
        onReconnect,
      )) {
        abort.signal.throwIfAborted();
        if (event.type === 'conversation') {
          conversationId = event.conversationId;
          activity.attachConversation(key, conversationId);
        }
        onEvent(event);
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
    cancel: () => active.current?.abort(),
  };
}
