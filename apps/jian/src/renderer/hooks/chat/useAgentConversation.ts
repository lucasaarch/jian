import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  addAttachments,
  attachmentContent,
  type DraftAttachment,
  unsupportedAttachments,
} from '../../lib/chat/attachments';
import { availableEfforts, type Effort } from '../../lib/chat/effort';
import { type ConversationMessage, textMessages } from '../../lib/chat/messages';
import { type ConversationModel, conversationModelsQuery } from '../../queries/chat-models';
import { conversationMessagesQuery } from '../../queries/conversations';
import { gatewayKey } from '../../queries/gateway';
import {
  type ChatModelChoice,
  saveChatModelChoice,
  useChatModelStore,
} from '../../stores/chatModelStore';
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
  const [files, setFiles] = useState<DraftAttachment[]>([]);
  const [notice, setNotice] = useState<string>();
  const [live, setLive] = useState<{
    messages: ConversationMessage[];
    answer: string;
    delegating?: boolean;
  } | null>(null);
  const modelQuery = useQuery(conversationModelsQuery(client, gatewayId));
  const models = modelQuery.data ?? [];
  const key = JSON.stringify([gatewayId, agentId]);
  const choice = useChatModelStore((state) => state.choices[key]);
  const model =
    models.find(({ key }) => key === choice?.modelKey) ??
    (!choice && models.length === 1 ? models[0] : undefined);
  const efforts = availableEfforts(model?.reasoningEfforts);
  const reasoningEffort =
    efforts.find((level) => choice?.modelKey === model?.key && level === choice?.reasoningEffort) ??
    efforts[0];
  const fast = Boolean(choice?.modelKey === model?.key && model?.fast && choice?.fast);
  const unsupportedFiles = unsupportedAttachments(files, model?.inputModalities);
  const contextKey = (thread: string | null, modelKey?: string) =>
    [...gatewayKey(gatewayId), 'composer-context', agentId, thread, modelKey] as const;
  const context = useQuery<number>({
    queryKey: contextKey(conversationId, model?.key),
    queryFn: skipToken,
  });

  function saveOptions(options: Omit<ChatModelChoice, 'modelKey'>) {
    if (model) saveChatModelChoice(key, { modelKey: model.key, ...options });
  }

  const controls = {
    models,
    model,
    findingModels: modelQuery.isPending,
    selectModel: (modelKey: string) => saveChatModelChoice(key, { modelKey }),
    efforts,
    reasoningEffort,
    selectEffort: (value: string) => {
      const level = efforts.find((effort) => effort === value);
      if (level) saveOptions({ reasoningEffort: level, fast });
    },
    fast,
    setFast: (value: boolean) => saveOptions({ reasoningEffort, fast: value }),
    contextTokens: context.data,
  };

  const turn = useMutation({
    mutationFn: async ({
      text,
      model,
      files,
      reasoningEffort,
      fast,
    }: {
      text: string;
      model: ConversationModel;
      files: DraftAttachment[];
      reasoningEffort?: Effort;
      fast: boolean;
    }) => {
      const content = await attachmentContent(text, files);
      const userMessage: ConversationMessage = {
        id: 'live-prompt',
        role: 'user',
        text,
        files: files.map(({ file }) => file.name),
      };
      setLive({ messages: [...textMessages(history.data), userMessage], answer: '' });
      let openedId: string | undefined;
      const delegationCalls = new Set<string>();
      try {
        return await send(
          gatewayId,
          agentId,
          {
            provider: model.provider,
            accountId: model.accountId,
            modelId: model.modelId,
            conversationId: conversationId ?? undefined,
            reasoningEffort,
            fast: model.fast ? fast : undefined,
            messages: [{ role: 'user', content }],
          },
          (event) => {
            if (event.type === 'conversation') openedId = event.conversationId;
            if (event.type === 'usage' && openedId && event.usage.contextInputTokens != null) {
              client.setQueryData(contextKey(openedId, model.key), event.usage.contextInputTokens);
            }
            if (
              (event.type === 'tool-call' || event.type === 'tool-result') &&
              event.toolName === 'delegate_analysis'
            ) {
              if (event.type === 'tool-call') delegationCalls.add(event.toolCallId);
              else delegationCalls.delete(event.toolCallId);
              const delegating = delegationCalls.size > 0;
              setLive((current) => (current ? { ...current, delegating } : null));
            }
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
      Boolean(model) &&
      !unsupportedFiles &&
      (conversationId === null || history.data !== undefined) &&
      (!active || live !== null),
    working: turn.isPending,
    canStop: live !== null && turn.isPending,
    status: turn.isPending
      ? live?.delegating
        ? 'Analyzing in parallel…'
        : live?.answer
          ? ''
          : 'Thinking…'
      : !model && !modelQuery.isError && !modelQuery.isPending
        ? models.length
          ? 'Choose a model to send your message.'
          : 'Connect a model provider to send messages.'
        : '',
    talking: Boolean(live?.answer),
    error: turn.error ?? modelQuery.error,
    retryModels: modelQuery.isError ? () => void modelQuery.refetch() : undefined,
    draft,
    setDraft,
    controls,
    files,
    notice: unsupportedFiles ? 'Remove unsupported files or choose another model.' : notice,
    attach(incoming: File[]) {
      const next = addAttachments(files, incoming);
      setFiles(next.attachments);
      setNotice(next.notice);
    },
    removeFile(id: string) {
      setFiles((current) => current.filter((file) => file.id !== id));
      setNotice(undefined);
    },
    cancel,
    submit(text: string) {
      if (!model || unsupportedFiles || turn.isPending || (!text && files.length === 0)) return;
      saveOptions({ reasoningEffort, fast });
      turn.mutate(
        { text, model, files, reasoningEffort, fast },
        {
          onSuccess: (id) => {
            setDraft((current) => (current.trim() === text ? '' : current));
            setFiles((current) => current.filter((file) => !files.includes(file)));
            setNotice(undefined);
            if (id && !conversationId) onOpenConversation(id);
          },
        },
      );
    },
  };
}

export type MessageModelControls = ReturnType<typeof useAgentConversation>['controls'];
