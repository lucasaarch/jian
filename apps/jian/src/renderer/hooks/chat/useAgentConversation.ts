import type { StreamConversationData } from '@jian/protocol';
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { transcribeAttachment } from '../../api/audio';
import { LocalGatewayUnavailableError } from '../../api/errors';
import { llmApi } from '../../api/llm';
import { currentTool, thinkingStatus } from '../../lib/chat/activity';
import {
  addAttachments,
  attachmentContent,
  type DraftAttachment,
  needsTranscription,
  unsupportedAttachments,
} from '../../lib/chat/attachments';
import { clearComposerDraft } from '../../lib/chat/composerDrafts';
import { availableEfforts, type Effort } from '../../lib/chat/effort';
import { type ConversationMessage, historyRows, messageBody } from '../../lib/chat/messages';
import { sourceChoices } from '../../lib/chat/recent-sources';
import { turnRows } from '../../lib/chat/turnRows';
import {
  type ConversationModel,
  conversationModelKey,
  useConversationModels,
} from '../../queries/chat-models';
import { conversationMessagesQuery, conversationsQuery } from '../../queries/conversations';
import { gatewayKey } from '../../queries/gateway';
import { agentDefaultsQuery } from '../../queries/gateway-defaults';
import {
  type ChatModelChoice,
  draftModelChoice,
  saveChatModelChoice,
  useChatModelStore,
} from '../../stores/chatModelStore';
import { rememberSources, useRecentSources } from '../../stores/recentSourcesStore';
import { cancelActiveTurn, useIsTurnActive } from '../../stores/turnActivityStore';
import { type LiveTurn, liveTurnStatus, updateLiveTurn } from './liveTurn';
import { createReplyWriter } from './replyWriter';
import { useComposerDraft } from './useComposerDraft';
import { useConversationControl } from './useConversationControl';
import { useConversationTurn } from './useConversationTurn';
import { useRemoteTurn } from './useRemoteTurn';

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
  initialDraft = '',
) {
  const client = useQueryClient();
  const history = useQuery(conversationMessagesQuery(gatewayId, agentId, conversationId));
  const savedMessages = useMemo(() => historyRows(history.data), [history.data]);
  const { data: conversations } = useQuery(conversationsQuery(gatewayId, agentId));
  const recentSelections = useRecentSources(gatewayId, agentId);
  const recentSources = useMemo(
    () => [
      ...recentSelections,
      ...(conversations ?? [])
        .toSorted((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
        .flatMap(({ sources }) => sourceChoices(sources)),
    ],
    [conversations, recentSelections],
  );
  const archived =
    conversations?.some(({ id, archived }) => id === conversationId && archived) ?? false;
  const status = conversations?.find(({ id }) => id === conversationId)?.status;
  const active = useIsTurnActive(gatewayId, agentId, conversationId);
  const [newControl, setNewControl] = useState<{ focus: number; id: string }>();
  const newConversationId = newControl?.focus === composerFocus ? newControl.id : undefined;
  const control = useConversationControl(
    gatewayId,
    agentId,
    conversationId ?? newConversationId ?? null,
    active || status === 'running' || Boolean(newConversationId && !conversationId),
    composerFocus,
  );
  type Sources = StreamConversationData['body']['sources'];
  const [draftSources, setDraftSources] = useState<{ focus: number; sources: Sources }>();
  const [sentSources, setSentSources] = useState<{ id: string; sources: Sources }>();
  const thread = conversations?.find(({ id }) => id === conversationId);
  const sources =
    conversationId === null
      ? draftSources?.focus === composerFocus
        ? draftSources.sources
        : undefined
      : thread
        ? thread.sources
        : sentSources?.id === conversationId
          ? sentSources.sources
          : undefined;
  const { send, cancel, isMounted } = useConversationTurn(composerFocus);
  const composerDraft = useComposerDraft(gatewayId, agentId, conversationId, initialDraft);
  const {
    key: draftKey,
    text: draft,
    setText: setDraft,
    files,
    setFiles,
    ready: draftReady,
  } = composerDraft;
  const [notice, setNotice] = useState<string>();
  const [live, setLive] = useState<TurnView | null>(null);
  const [handoffId, setHandoffId] = useState<string>();
  // A run started in this Desktop can outlive its original view when the user navigates away.
  const remoteRunId = !live && control.data?.requestId ? control.data.runId : null;
  const acknowledgeSteering = useCallback(
    (id: string) => control.acknowledgeSteering(id),
    [control.acknowledgeSteering],
  );
  useRemoteTurn(
    gatewayId,
    agentId,
    conversationId,
    remoteRunId,
    composerFocus,
    acknowledgeSteering,
  );
  useEffect(() => {
    if (handoffId !== conversationId || (history.data === undefined && !history.isError)) return;
    setLive(null);
    setHandoffId(undefined);
  }, [conversationId, handoffId, history.data, history.isError]);
  const reducedMotion = useReducedMotion() ?? false;
  const stopWriting = useRef<(() => void) | undefined>(undefined);
  const preparation = useRef<AbortController | undefined>(undefined);
  const [transcribing, setTranscribing] = useState(false);
  useEffect(
    () => () => {
      stopWriting.current?.();
      preparation.current?.abort();
    },
    [],
  );
  const modelQuery = useConversationModels(gatewayId);
  const models = modelQuery.data;
  const key = JSON.stringify([gatewayId, agentId]);
  const savedChoice = useChatModelStore((state) => state.choices[key]);
  const savedDraft = useChatModelStore((state) => state.draftChoices[key]);
  const defaults = useQuery({
    ...agentDefaultsQuery(gatewayId, agentId),
    select: (data) => data.effective,
  });
  const defaultModel = conversationId === null ? defaults.data?.conversationModel : undefined;
  const defaultModelKey = defaultModel
    ? conversationModelKey(defaultModel.accountId, defaultModel.modelId)
    : null;
  const choice =
    conversationId === null
      ? draftModelChoice(savedDraft, defaultModelKey, savedChoice)
      : savedChoice;
  const findingModels = modelQuery.isPending || (conversationId === null && defaults.isPending);
  const model = findingModels
    ? undefined
    : (models.find(({ key }) => key === choice?.modelKey) ??
      (!choice && !modelQuery.isLoadingCatalogs && models.length === 1 ? models[0] : undefined));
  const efforts = availableEfforts(model?.reasoningEfforts);
  const reasoningEffort =
    efforts.find((level) => choice?.modelKey === model?.key && level === choice?.reasoningEffort) ??
    efforts[0];
  const fast = Boolean(choice?.modelKey === model?.key && model?.fast && choice?.fast);
  const unsupportedFiles = unsupportedAttachments(files, model?.inputModalities);
  const acceptsNativeAudio =
    model?.provider === 'google' && (model.inputModalities?.includes('audio') ?? true);
  const audioNeedsAccount =
    files.some((file) => needsTranscription(file, acceptsNativeAudio)) &&
    !defaults.data?.audioAccountId;
  const contextKey = (thread: string | null, modelKey?: string) =>
    [...gatewayKey(gatewayId), 'composer-context', agentId, thread, modelKey] as const;
  type ContextUsage = {
    used: number;
    breakdown?: {
      conversation: number;
      tools: number;
      skills: number;
      memories: number;
      instructions: number;
      other: number;
    };
  };
  const context = useQuery<ContextUsage>({
    queryKey: contextKey(conversationId, model?.key),
    queryFn: skipToken,
  });
  const persistedContextModel = thread?.contextUsage
    ? models.find(
        (candidate) =>
          candidate.provider === thread.contextUsage?.provider &&
          candidate.accountId === thread.contextUsage?.accountId &&
          candidate.modelId === thread.contextUsage?.modelId,
      )
    : undefined;
  const contextTokens =
    context.data ??
    (thread?.contextUsage && persistedContextModel
      ? { used: thread.contextUsage.used, breakdown: thread.contextUsage.breakdown }
      : undefined);

  function chooseModel(next: ChatModelChoice) {
    saveChatModelChoice(key, next, conversationId === null ? defaultModelKey : undefined);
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
    contextTokens,
    contextLimit: persistedContextModel?.contextWindow ?? model?.contextWindow,
  };

  const turn = useMutation({
    mutationFn: async ({
      text,
      model,
      files,
      submittedDraft,
      reasoningEffort,
      fast,
      command,
    }: {
      text: string;
      model: ConversationModel;
      files: DraftAttachment[];
      submittedDraft: string;
      reasoningEffort?: Effort;
      fast: boolean;
      command?: 'compact';
    }) => {
      let openedId: string | undefined;
      let writer: ReturnType<typeof createReplyWriter> | undefined;
      let finishWriting: (() => Promise<void>) | undefined;
      try {
        const controller = new AbortController();
        preparation.current = controller;
        setTranscribing(files.some((file) => needsTranscription(file, acceptsNativeAudio)));
        const content = await attachmentContent(text, files, {
          acceptsNative: acceptsNativeAudio,
          transcribe: (input) => transcribeAttachment(gatewayId, agentId, input, controller.signal),
        });
        controller.signal.throwIfAborted();
        preparation.current = undefined;
        setTranscribing(false);
        const userMessage: ConversationMessage = {
          id: 'live-prompt',
          role: 'user',
          ...messageBody(content),
        };
        let current: LiveTurn = {
          messages: [...savedMessages, userMessage],
          segmentId: 'live-answer',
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
            ...(conversationId === null && sources ? { sources } : {}),
            ...(conversationId === null ? { protection: control.protection } : {}),
            reasoningEffort,
            fast: model.fast ? fast : undefined,
            ...(command ? { composerCommand: command } : {}),
            messages: [{ role: 'user', content }],
          },
          (event) => {
            if (event.type === 'conversation' && !openedId) {
              openedId = event.conversationId;
              const submittedFileIds = new Set(files.map(({ id }) => id));
              setFiles((current) => current.filter(({ id }) => !submittedFileIds.has(id)));
              void clearComposerDraft(draftKey);
              if (conversationId === null) {
                if (isMounted()) setNewControl({ focus: composerFocus, id: openedId });
                void client.invalidateQueries({
                  queryKey: conversationsQuery(gatewayId, agentId).queryKey,
                });
              }
            }
            if (event.type === 'usage' && openedId && event.usage.contextInputTokens != null) {
              const key = contextKey(openedId, model.key);
              const previous = client.getQueryData<ContextUsage>(key);
              client.setQueryData<ContextUsage>(key, {
                used: event.usage.contextInputTokens,
                breakdown: event.usage.contextBreakdown ?? previous?.breakdown,
              });
            }
            current = updateLiveTurn(current, event);
            if (event.type === 'steering') control.acknowledgeSteering(event.id);
            reply.update(current.answer);
            if (event.type === 'tool-call') reply.reveal();
            publish();
            return liveTurnStatus(current);
          },
          () => {
            current = { ...current, reconnecting: true };
            publish();
          },
          () => setNotice('Could not stop the current turn. Try again.'),
        );
      } catch (error) {
        // The conversation event confirms the gateway has accepted the prompt.
        if (!openedId) setDraft((current) => current || submittedDraft);
        if (!(error instanceof Error && error.name === 'AbortError')) throw error;
        return openedId;
      } finally {
        preparation.current?.abort();
        preparation.current = undefined;
        setTranscribing(false);
        await Promise.all([
          finishWriting?.(),
          conversationId ? history.refetch({ cancelRefetch: false }) : undefined,
        ]);
        writer?.stop();
        stopWriting.current = undefined;
      }
    },
    onSuccess: (id, { files: sentFiles }) => {
      if (id) setFiles((current) => current.filter((file) => !sentFiles.includes(file)));
      setNotice(undefined);
      if (id && !conversationId && isMounted()) {
        setHandoffId(id);
        setSentSources({ id, sources });
        onOpenConversation(id, true);
      } else {
        setLive(null);
      }
    },
    onError: () => setLive(null),
  });

  const usingTool = live?.streaming && currentTool(live.turn.tools);
  const reconnecting = live?.turn.reconnecting === true;
  const talking =
    !reconnecting &&
    !usingTool &&
    Boolean(live?.turn.answer && (live.turn.responding || !live.streaming));
  const activityStatus =
    turn.isPending || active || status === 'running' || remoteRunId
      ? live?.turn.responding && live.turn.answer.trim() && !live.visible.trim()
        ? liveTurnStatus(live.turn)
        : (talking || usingTool || live?.streaming === false) && !reconnecting
          ? ''
          : live
            ? liveTurnStatus(live.turn)
            : thinkingStatus
      : '';
  const working = turn.isPending || active || status === 'running' || Boolean(control.data?.runId);
  const canSubmitControl = !archived && !control.pending && Boolean(control.data?.runId);

  return {
    control,
    canSubmitControl,
    sources,
    recentSources,
    chooseSources(value: Sources) {
      if (value) rememberSources(gatewayId, agentId, value);
      setDraftSources({ focus: composerFocus, sources: value });
    },
    history,
    messages: [
      ...(live
        ? [
            ...live.turn.messages,
            ...turnRows({
              id: live.turn.segmentId,
              text: live.turn.answer,
              calls: live.turn.tools,
              visible: live.visible,
              live: live.streaming,
              writing: !reducedMotion,
              status: activityStatus || undefined,
            }),
          ]
        : savedMessages),
      ...control.sentDuringTurn
        .filter(({ id }) => !live?.turn.messages.some((message) => message.id === id))
        .map(({ id, text }) => ({ id, role: 'user' as const, text })),
    ],
    activityStatus: live ? '' : activityStatus,
    archived,
    loading: conversationId !== null && history.isPending && !live,
    canSend:
      draftReady &&
      Boolean(model) &&
      !archived &&
      !unsupportedFiles &&
      !audioNeedsAccount &&
      (conversationId === null || history.data !== undefined) &&
      (!active || live !== null),
    working,
    canStop: transcribing || (live ? live.streaming : active || Boolean(remoteRunId)),
    status: archived
      ? 'Restore this conversation to send messages.'
      : transcribing
        ? 'Transcribing audio…'
        : !model && !modelQuery.error && !findingModels && !(choice && modelQuery.isLoadingCatalogs)
          ? models.length
            ? 'Choose a model to send your message.'
            : 'Connect a model provider to send messages.'
          : '',
    error: [turn.error, modelQuery.error].find(
      (error) => error && !(error instanceof LocalGatewayUnavailableError),
    ),
    retryModels:
      modelQuery.error && !(modelQuery.error instanceof LocalGatewayUnavailableError)
        ? () => void modelQuery.refetch()
        : undefined,
    draft,
    setDraft,
    clearSentDraft(sentDraft: string, sentFiles: DraftAttachment[]) {
      setDraft((current) => (current === sentDraft ? '' : current));
      const ids = new Set(sentFiles.map(({ id }) => id));
      setFiles((current) => current.filter(({ id }) => !ids.has(id)));
    },
    controls,
    keepModel: () => saveOptions({ reasoningEffort, fast }),
    files,
    notice: audioNeedsAccount
      ? 'Choose a model that reads audio or connect an audio account in Settings → Defaults.'
      : unsupportedFiles
        ? 'Remove unsupported files or choose another model.'
        : notice,
    attach(incoming: File[]) {
      const next = addAttachments(files, incoming);
      setFiles((current) => addAttachments(current, incoming).attachments);
      setNotice(next.notice);
    },
    removeFile(id: string) {
      setFiles((current) => current.filter((file) => file.id !== id));
      setNotice(undefined);
    },
    cancel: () => {
      if (preparation.current) preparation.current.abort();
      else if (live) cancel();
      else {
        const cancelledLocal = cancelActiveTurn(gatewayId, agentId, conversationId);
        const requestId = control.data?.requestId;
        if (!cancelledLocal && requestId) {
          void llmApi.cancelTurn(gatewayId, agentId, requestId).catch(() => {
            setNotice('Could not stop the current turn. Try again.');
          });
        }
      }
    },
    submit(text: string, command?: 'compact') {
      if (working) {
        if (!text || !canSubmitControl) return;
        void control.steer(text).then((accepted) => {
          if (accepted) setDraft((current) => (current === draft ? '' : current));
        });
        return;
      }
      if (
        !model ||
        archived ||
        unsupportedFiles ||
        audioNeedsAccount ||
        turn.isPending ||
        (!text && files.length === 0)
      )
        return;
      saveOptions({ reasoningEffort, fast });
      setDraft('');
      turn.mutate({ text, model, files, submittedDraft: draft, reasoningEffort, fast, command });
    },
  };
}

export type MessageModelControls = ReturnType<typeof useAgentConversation>['controls'];
