import type { GetConversationResponse, StreamConversationData } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useConversationTurn } from '../../hooks/useConversationTurn';
import { conversationMessagesQuery } from '../../queries/conversations';
import { modelsQuery } from '../../queries/llm';
import { providersQuery } from '../../queries/providers';
import { useIsTurnActive } from '../../stores/turnActivityStore';

type Model = Pick<StreamConversationData['body'], 'provider' | 'modelId'> & {
  accountId: string;
  label: string;
};

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((part: unknown) => {
      if (
        part &&
        typeof part === 'object' &&
        'type' in part &&
        part.type === 'text' &&
        'text' in part &&
        typeof part.text === 'string'
      )
        return [part.text];
      return [];
    })
    .join('\n');
}

function textMessages(history: GetConversationResponse | undefined): Message[] {
  return (history ?? []).flatMap(({ id, role, content }) => {
    if (role !== 'user' && role !== 'assistant') return [];
    const text = messageText(content);
    return text.trim() ? [{ id, role, text }] : [];
  });
}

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
  const [models, setModels] = useState<Model[]>([]);
  const [modelIndex, setModelIndex] = useState('');
  const [live, setLive] = useState<{ messages: Message[]; answer: string } | null>(null);
  const model = modelIndex === '' ? undefined : models[Number(modelIndex)];

  const findModels = useMutation({
    mutationFn: async () => {
      const { persister: _savedAccounts, ...accountsQuery } = providersQuery(gatewayId);
      const accounts = (await client.fetchQuery(accountsQuery)).filter((account) => account.active);
      if (!accounts.length) throw new Error('Connect a model provider to send messages.');

      const offered = await Promise.allSettled(
        accounts.map(async ({ id, label, provider }) => {
          const { persister: _savedModels, ...query } = modelsQuery(gatewayId, {
            accountId: id,
            provider,
          });
          const catalog = await client.fetchQuery(query);
          return catalog
            .filter(
              ({ outputModalities }) => !outputModalities || outputModalities.includes('text'),
            )
            .map(({ id: modelId, displayName }) => ({
              provider,
              accountId: id,
              modelId,
              label: `${displayName || modelId} · ${label}`,
            }));
        }),
      );
      const available = offered.flatMap((result) =>
        result.status === 'fulfilled' ? result.value : [],
      );
      if (!available.length) throw new Error('No text models could be loaded.');
      return available;
    },
  });

  const turn = useMutation({
    mutationFn: async ({ text, model }: { text: string; model: Model }) => {
      const userMessage: Message = { id: 'live-prompt', role: 'user', text };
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
