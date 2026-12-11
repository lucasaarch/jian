import type { ListConversationsResponse } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import { type RefObject, useLayoutEffect, useRef } from 'react';
import { conversationsQuery } from '../../queries/conversations';
import {
  type ConversationIdentity,
  markConversationRead,
} from '../../stores/conversationReadStore';

interface ViewedConversation extends ConversationIdentity {
  thread?: ListConversationsResponse[number];
  enteredAt: string;
  fromNewChat: boolean;
}

export function useConversationReadState(
  gatewayId: string | undefined,
  agentId: string | undefined,
  conversationId: string | null,
  carriedFromNewChat: RefObject<ConversationIdentity | undefined>,
) {
  const viewed = useRef<ViewedConversation>(undefined);
  const { data } = useQuery({
    ...conversationsQuery(gatewayId ?? '', agentId ?? null),
    enabled: Boolean(gatewayId && agentId && conversationId),
  });
  const thread = data?.find(({ id }) => id === conversationId);

  useLayoutEffect(() => {
    const previous = viewed.current;
    if (
      previous &&
      previous.gatewayId === gatewayId &&
      previous.agentId === agentId &&
      previous.conversationId === conversationId
    ) {
      // A cold cache may first report an already finished turn after entering the thread.
      if (
        !previous.fromNewChat &&
        !previous.thread &&
        thread?.lastCompletedAt &&
        thread.lastCompletedAt < previous.enteredAt
      ) {
        markConversationRead(previous, thread);
      }
      previous.thread = thread;
      return;
    }

    if (previous) markConversationRead(previous, previous.thread);
    viewed.current = undefined;
    if (!gatewayId || !agentId || !conversationId) return;

    const carried = carriedFromNewChat.current;
    const fromNewChat =
      carried?.gatewayId === gatewayId &&
      carried.agentId === agentId &&
      carried.conversationId === conversationId;
    carriedFromNewChat.current = undefined;
    const identity = { gatewayId, agentId, conversationId };
    viewed.current = { ...identity, thread, enteredAt: new Date().toISOString(), fromNewChat };
    if (!fromNewChat) markConversationRead(identity, thread);
  }, [agentId, carriedFromNewChat, conversationId, gatewayId, thread]);
}
