import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addAttachments,
  attachmentContent,
  type DraftAttachment,
  unsupportedAttachments,
} from '../../lib/chat/attachments';
import { availableEfforts, type Effort } from '../../lib/chat/effort';
import { type ConversationMessage, historyRows } from '../../lib/chat/messages';
import { turnRows } from '../../lib/chat/turnRows';
import {
  type ConversationModel,
  conversationModelKey,
  conversationModelsQuery,
} from '../../queries/chat-models';
import { conversationMessagesQuery, conversationsQuery } from '../../queries/conversations';
import { gatewayKey } from '../../queries/gateway';
import { gatewayDefaultsQuery } from '../../queries/gateway-defaults';
import {
  type ChatModelChoice,
  saveChatModelChoice,
  useChatModelStore,
} from '../../stores/chatModelStore';
import { cancelActiveTurn, useIsTurnActive } from '../../stores/turnActivityStore';
import { type LiveTurn, updateLiveTurn } from './liveTurn';
import { createReplyWriter } from './replyWriter';
import { useConversationTurn } from './useConversationTurn';

interface TurnView {
  turn: LiveTurn;
  visible: string;
  streaming: boolean;
}

export function useAgentConversation(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
  composerFocus: number,
  onOpenConversation: (id: string, fromNewChat?: boolean) => void,
) {
  const client = useQueryClient();
  const history = useQuery(conversationMessagesQuery(gatewayId, agentId, conversationId));
  const savedMessages = useMemo(() => historyRows(history.data), [history.data]);
  const { data: conversations } = useQuery({
    ...conversationsQuery(gatewayId, agentId),
    enabled: conversationId !== null,
  });
  const archived =
    conversations?.some(({ id, archived }) => id === conversationId && archived) ?? false;
  const status = conversations?.find(({ id }) => id === conversationId)?.status;
  const active = useIsTurnActive(gatewayId, agentId, conversationId);
  const { send, cancel, isMounted } = useConversationTurn();
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<DraftAttachment[]>([]);
  const [notice, setNotice] = useState<string>();
  const [live, setLive] = useState<TurnView | null>(null);
  const reducedMotion = useReducedMotion() ?? false;
  const stopWriting = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stopWriting.current?.(), []);
  const modelQuery = useQuery(conversationModelsQuery(client, gatewayId));
  const models = modelQuery.data ?? [];
  const key = JSON.stringify([gatewayId, agentId]);
  const savedChoice = useChatModelStore((state) => state.choices[key]);
  const [draftChoice, setDraftChoice] = useState<{ focus: number; choice: ChatModelChoice }>();
  const defaults = useQuery({
    ...gatewayDefaultsQuery(gatewayId),
    enabled: conversationId === null,
  });
  const defaultModel = conversationId === null ? defaults.data?.conversationModel : undefined;
  const choice =
    conversationId === null && draftChoice?.focus === composerFocus
      ? draftChoice.choice
      : defaultModel
        ? { modelKey: conversationModelKey(defaultModel.accountId, defaultModel.modelId) }
        : savedChoice;
  const findingModels = modelQuery.isPending || (conversationId === null && defaults.isPending);
  const model = findingModels
    ? undefined
    : (models.find(({ key }) => key === choice?.modelKey) ??
      (!choice && models.length === 1 ? models[0] : undefined));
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

  function chooseModel(next: ChatModelChoice) {
    if (conversationId === null) setDraftChoice({ focus: composerFocus, choice: next });
    saveChatModelChoice(key, next);
  }

  function saveOptions(options: Omit<ChatModelChoice, 'modelKey'>) {
    if (model) chooseModel({ modelKey: model.key, ...options });
  }

  const controls = {
    models,
    model,
    findingModels,
    selectModel: (modelKey: string) => chooseModel({ modelKey }),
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
      submittedDraft,
      reasoningEffort,
      fast,
    }: {
      text: string;
      model: ConversationModel;
      files: DraftAttachment[];
      submittedDraft: string;
      reasoningEffort?: Effort;
      fast: boolean;
    }) => {
      let openedId: string | undefined;
      let writer: ReturnType<typeof createReplyWriter> | undefined;
      let finishWriting: (() => Promise<void>) | undefined;
      try {
        const content = await attachmentContent(text, files);
        const userMessage: ConversationMessage = {
          id: 'live-prompt',
          role: 'user',
          text,
          files: files.map(({ file }) => file.name),
        };
        let current: LiveTurn = {
          messages: [...savedMessages, userMessage],
          answer: '',
          tools: [],
        };
        let streaming = true;
        const publish = () => {
          if (isMounted()) setLive({ turn: current, visible: writer?.visible ?? '', streaming });
        };
        const reply = createReplyWriter(publish, reducedMotion);
        writer = reply;
        stopWriting.current = reply.stop;
        finishWriting = () => {
          streaming = false;
          current = { ...current, reconnecting: false };
          publish();
          return reply.finish();
        };
        publish();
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
            current = updateLiveTurn(current, event);
            reply.update(current.answer);
            if (event.type === 'tool-call') reply.reveal();
            publish();
          },
          () => {
            current = { ...current, reconnecting: true };
            publish();
          },
        );
      } catch (error) {
        // The conversation event confirms the gateway has accepted the prompt.
        if (!openedId) setDraft((current) => current || submittedDraft);
        if (!(error instanceof Error && error.name === 'AbortError')) throw error;
        return openedId;
      } finally {
        await Promise.all([
          finishWriting?.(),
          conversationId
            ? history.refetch({ cancelRefetch: false })
            : openedId
              ? client
                  .fetchQuery(conversationMessagesQuery(gatewayId, agentId, openedId))
                  .catch(() => {})
              : undefined,
        ]);
        writer?.stop();
        stopWriting.current = undefined;
      }
    },
    onSuccess: (id, { files: sentFiles }) => {
      setFiles((current) => current.filter((file) => !sentFiles.includes(file)));
      setNotice(undefined);
      if (id && !conversationId && isMounted()) onOpenConversation(id, true);
      setLive(null);
    },
    onError: () => setLive(null),
  });

  const usingTool = live?.streaming && live.turn.tools.some((tool) => !tool.result);
  const reconnecting = live?.turn.reconnecting === true;
  const talking =
    !reconnecting &&
    !usingTool &&
    Boolean(live?.turn.answer && (live.turn.responding || !live.streaming));

  return {
    history,
    messages: live
      ? [
          ...live.turn.messages,
          ...turnRows({
            id: 'live-answer',
            text: live.turn.answer,
            calls: live.turn.tools,
            visible: live.visible,
            live: live.streaming,
            writing: !reducedMotion,
          }),
        ]
      : savedMessages,
    activityStatus:
      turn.isPending || active
        ? reconnecting
          ? 'Reconnecting…'
          : talking || usingTool || live?.streaming === false
            ? ''
            : 'Thinking…'
        : '',
    loading: conversationId !== null && history.isPending,
    canSend:
      Boolean(model) &&
      !archived &&
      !unsupportedFiles &&
      (conversationId === null || history.data !== undefined) &&
      (!active || live !== null),
    working: turn.isPending || active || status === 'running',
    canStop: live ? live.streaming : active,
    status: archived
      ? 'Restore this conversation to send messages.'
      : !model && !modelQuery.isError && !findingModels
        ? models.length
          ? 'Choose a model to send your message.'
          : 'Connect a model provider to send messages.'
        : '',
    talking,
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
    cancel: () => {
      if (live) cancel();
      else cancelActiveTurn(gatewayId, agentId, conversationId);
    },
    submit(text: string) {
      if (!model || archived || unsupportedFiles || turn.isPending || (!text && files.length === 0))
        return;
      saveOptions({ reasoningEffort, fast });
      setDraft('');
      turn.mutate({ text, model, files, submittedDraft: draft, reasoningEffort, fast });
    },
  };
}

export type MessageModelControls = ReturnType<typeof useAgentConversation>['controls'];
