import type { LlmStreamEvent, StreamConversationData } from '@jian/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { llmApi } from '../../api/llm';
import { refreshConversation } from '../../queries/conversations';
import { useTurnActivityStore } from '../../stores/turnActivityStore';

export function useConversationTurn() {
  const client = useQueryClient();
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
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
    const key = activity.begin(gatewayId, agentId, input.conversationId ?? null);
    if (!key) throw new Error('A turn is already running for this conversation.');

    const abort = new AbortController();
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

  return { send, cancel: () => active.current?.abort() };
}
