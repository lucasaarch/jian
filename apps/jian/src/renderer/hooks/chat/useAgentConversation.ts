import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type ConversationMessage, textMessages } from '../../lib/chat/messages';
import { type ConversationModel, fetchConversationModels } from '../../queries/chat-models';
import { conversationMessagesQuery } from '../../queries/conversations';
import { useIsTurnActive } from '../../stores/turnActivityStore';
import { useConversationTurn } from './useConversationTurn';

export function useAgentConversation(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
  onOpenConversation: (id: string) => void,
) {
  const client = useQueryClient();
  const history = useQuery(conversationMessagesQuery(gatewayId, agentId, conversationId));
  const active = useIsTurnActive(gatewayId, agentId, conversationId);
  const { send, cancel } = useConversationTurn();
  const [draft, setDraft] = useState('');
  const [models, setModels] = useState<ConversationModel[]>([]);
  const [modelIndex, setModelIndex] = useState('');
  const [live, setLive] = useState<{ messages: ConversationMessage[]; answer: string } | null>(
    null,
  );
  const model = modelIndex === '' ? undefined : models[Number(modelIndex)];

  const findModels = useMutation({
    mutationFn: () => fetchConversationModels(client, gatewayId),
  });

  const turn = useMutation({
    mutationFn: async ({ text, model }: { text: string; model: ConversationModel }) => {
      const userMessage: ConversationMessage = { id: 'live-prompt', role: 'user', text };
      setLive({ messages: [...textMessages(history.data), userMessage], answer: '' });
      let openedId: string | undefined;
      try {
        return await send(
          gatewayId,
          agentId,
          {
            provider: model.provider,
            accountId: model.accountId,
            modelId: model.modelId,
            conversationId: conversationId ?? undefined,
            messages: [{ role: 'user', content: text }],
          },
          (event) => {
            if (event.type === 'conversation') openedId = event.conversationId;
            if (event.type === 'text-delta') {
              setLive((current) =>
                current ? { ...current, answer: current.answer + event.text } : null,
              );
            }
          },
        );
      } catch (error) {
        if (!(error instanceof Error && error.name === 'AbortError')) throw error;
        return openedId;
      } finally {
        if (conversationId) await history.refetch({ cancelRefetch: false });
        setLive(null);
      }
    },
  });

  return {
    history,
    messages: live
      ? [
          ...live.messages,
          ...(live.answer
            ? [{ id: 'live-answer', role: 'assistant' as const, text: live.answer }]
            : []),
        ]
      : textMessages(history.data),
    loading: conversationId !== null && history.isPending,
    canSend:
      (conversationId === null || history.data !== undefined) &&
      (!active || live !== null) &&
      (models.length === 0 || model !== undefined),
    working: turn.isPending || findModels.isPending,
    canStop: live !== null && turn.isPending,
    status: findModels.isPending
      ? 'Loading models…'
      : turn.isPending
        ? live?.answer
          ? ''
          : 'Thinking…'
        : models.length && !model
          ? 'Choose a model to send your message.'
          : '',
    talking: Boolean(live?.answer),
    error: turn.error ?? findModels.error,
    draft,
    setDraft,
    models,
    modelIndex,
    setModelIndex,
    cancel,
    submit(text: string) {
      if (model) {
        turn.mutate(
          { text, model },
          {
            onSuccess: (id) => {
              setDraft((current) => (current.trim() === text ? '' : current));
              if (id && !conversationId) onOpenConversation(id);
            },
          },
        );
      } else if (!models.length) {
        findModels.mutate(undefined, { onSuccess: setModels });
      }
    },
  };
}
