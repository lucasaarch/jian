import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import {
  type ConversationControlAction,
  type ConversationProtection,
  conversationControlApi,
} from '../../api/conversation-control';
import { conversationControlQuery } from '../../queries/conversation-control';
import { conversationControlKey } from '../../queries/conversations';

type SteeringAction = Extract<ConversationControlAction, { action: 'steer' }>;
interface DraftControl {
  focus: number;
  protection: ConversationProtection;
}

export function useConversationControl(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
  working: boolean,
  focus: number,
) {
  const client = useQueryClient();
  const options = conversationControlQuery(gatewayId, agentId, conversationId, working);
  const query = useQuery(options);
  const [draft, setDraft] = useState<DraftControl>();
  const draftControl: DraftControl = draft?.focus === focus ? draft : { focus, protection: 'auto' };
  const steering = useRef<SteeringAction | undefined>(undefined);
  const [sentDuringTurn, setSentDuringTurn] = useState<SteeringAction[]>([]);
  const acknowledgeSteering = useCallback((id: string) => {
    setSentDuringTurn((current) => current.filter((message) => message.id !== id));
  }, []);
  const submitting = useRef(false);
  const mutation = useMutation({
    mutationFn: (input: { conversationId: string; action: ConversationControlAction }) =>
      conversationControlApi.update(gatewayId, agentId, input.conversationId, input.action),
    onSuccess: async (data, input) => {
      const queryKey = conversationControlKey(gatewayId, agentId, input.conversationId);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      void client.invalidateQueries({ queryKey });
    },
  });

  async function update(action: ConversationControlAction) {
    if (submitting.current) return false;
    if (!conversationId) {
      if (action.action !== 'protection') return false;
      setDraft({ focus, protection: action.mode });
      return true;
    }
    submitting.current = true;
    try {
      await mutation.mutateAsync({ conversationId, action });
      return true;
    } catch {
      return false;
    } finally {
      submitting.current = false;
    }
  }

  async function steer(text: string) {
    const runId = query.data?.runId;
    if (!runId || submitting.current) return false;
    const previous = steering.current;
    const action =
      previous?.runId === runId && previous.text === text
        ? previous
        : { action: 'steer' as const, runId, id: crypto.randomUUID(), text };
    steering.current = action;
    setSentDuringTurn((current) => [...current, action]);
    const accepted = await update(action);
    if (accepted) steering.current = undefined;
    else setSentDuringTurn((current) => current.filter(({ id }) => id !== action.id));
    return accepted;
  }

  return {
    data: query.data,
    sentDuringTurn,
    acknowledgeSteering,
    protection: conversationId ? (query.data?.protection ?? 'auto') : draftControl.protection,
    canUpdate: !conversationId || Boolean(query.data),
    pending: mutation.isPending,
    error: conversationId ? (mutation.error ?? query.error) : null,
    update,
    steer,
  };
}
