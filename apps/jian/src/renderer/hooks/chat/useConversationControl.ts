import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  type ConversationControlAction,
  type ConversationObjective,
  type ConversationProtection,
  conversationControlApi,
} from '../../api/conversation-control';
import { conversationControlQuery } from '../../queries/conversation-control';

type ObjectiveAction = Extract<ConversationControlAction, { action: 'objective' }>;
type SteeringAction = Extract<ConversationControlAction, { action: 'steer' }>;
interface DraftControl {
  focus: number;
  protection: ConversationProtection;
  objective: ConversationObjective | null;
  error: Error | null;
}

export function objectiveCommand(text: string): ObjectiveAction | undefined {
  if (text === '/done') return { action: 'objective', status: 'completed' };
  if (text === '/objective cancel') return { action: 'objective', status: 'cancelled' };
  const objective = /^\/objective\s+([\s\S]+)$/.exec(text)?.[1]?.trim();
  if (objective) return { action: 'objective', status: 'active', text: objective };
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
  const draftControl: DraftControl =
    draft?.focus === focus ? draft : { focus, protection: 'auto', objective: null, error: null };
  const steering = useRef<SteeringAction | undefined>(undefined);
  const submitting = useRef(false);
  const mutation = useMutation({
    mutationFn: (input: { conversationId: string; action: ConversationControlAction }) =>
      conversationControlApi.update(gatewayId, agentId, input.conversationId, input.action),
    onSuccess: async (data, input) => {
      const { queryKey } = conversationControlQuery(
        gatewayId,
        agentId,
        input.conversationId,
        working,
      );
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      void client.invalidateQueries({ queryKey });
    },
  });

  async function update(action: ConversationControlAction) {
    if (submitting.current) return false;
    if (!conversationId) {
      if (action.action === 'protection')
        setDraft({ ...draftControl, protection: action.mode, error: null });
      else if (action.action === 'objective') {
        const text = action.status === 'active' ? action.text : undefined;
        if (text && text.length > 4000) {
          setDraft({
            ...draftControl,
            error: new Error('Objectives can be up to 4,000 characters.'),
          });
          return false;
        }
        setDraft({
          ...draftControl,
          objective: text ? { text, status: 'active', continuations: 0 } : null,
          error: null,
        });
      } else {
        return false;
      }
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
    const accepted = await update(action);
    if (accepted) steering.current = undefined;
    return accepted;
  }

  return {
    data: query.data,
    lookupError: query.error,
    protection: conversationId ? (query.data?.protection ?? 'auto') : draftControl.protection,
    objective: conversationId ? (query.data?.objective ?? null) : draftControl.objective,
    initial: { protection: draftControl.protection, objective: draftControl.objective?.text },
    canUpdate: !conversationId || Boolean(query.data),
    pending: mutation.isPending,
    error: conversationId ? mutation.error : draftControl.error,
    update,
    steer,
  };
}
