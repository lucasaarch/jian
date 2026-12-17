import type { GetAgentResponse } from '@jian/protocol';
import { useIsPresent } from 'motion/react';
import { useContext, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { GatewayHttpError, LocalGatewayUnavailableError } from '../../api/errors';
import { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { useLiveVoice } from '../../hooks/chat/useLiveVoice';
import { useOpenConversationLink } from '../../hooks/chat/useOpenConversationLink';
import { useProjectRepositories } from '../../hooks/chat/useProjectRepositories';
import { useStickToEnd } from '../../hooks/chat/useStickToEnd';
import { useVoiceNote } from '../../hooks/chat/useVoiceNote';
import { isLiveAttachment } from '../../lib/chat/attachments';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useShell } from '../shell/shellContext';
import { ToolbarItem } from '../shell/slots';
import { Veil } from '../ui/Veil';
import { WorkspacePageFade } from '../workspace/WorkspacePages';
import { ChatContextBar, ConversationToolbar } from './ChatContextBar';
import { ConversationActivityPopover } from './ConversationActivityPopover';
import { ConversationBody } from './ConversationBody';
import { ConversationControls } from './ConversationControls';
import { ConversationFooter } from './ConversationFooter';
import { PendingConversationRequests } from './ConversationInterventions';
import { DropZone } from './DropZone';
import { LiveVoiceControl } from './LiveVoiceControl';
import { VoiceNoteControl } from './VoiceNoteControl';

export function AgentPage({
  gatewayId,
  agent,
  conversationId,
  composerFocus,
  initialDraft,
  localSources = false,
  onOpenConversation,
}: {
  gatewayId: string;
  agent: Pick<GetAgentResponse, 'id' | 'name' | 'avatar'>;
  conversationId: string | null;
  composerFocus: number;
  initialDraft?: string;
  localSources?: boolean;
  onOpenConversation: (conversationId: string | null, fromNewChat?: boolean) => void;
}) {
  const conversation = useAgentConversation(
    gatewayId,
    agent.id,
    conversationId,
    composerFocus,
    onOpenConversation,
    initialDraft,
  );
  const gatewayOnline = useGatewaysStore(
    (state) => state.gateways.get(gatewayId)?.status === 'connected',
  );
  const repositories = useProjectRepositories(gatewayId, agent.id, gatewayOnline);
  const scope = JSON.stringify([gatewayId, agent.id, conversationId]);
  const present = useIsPresent();
  const live = useLiveVoice();
  const { registerView } = live;
  const shell = useShell();
  const { body: contentPane } = shell.columns.content;
  const openConversationLink = useOpenConversationLink({
    gatewayId,
    agentId: agent.id,
    conversationId,
  });
  const pageFade = useContext(WorkspacePageFade);
  const note = useVoiceNote(conversation.attach, scope);
  const origin = live.call?.origin;
  const activeHere = origin?.scope === scope;
  const activeCall = activeHere ? live.call : undefined;
  const callingAgent = origin?.gatewayId === gatewayId && origin.agentId === agent.id;
  const liveError = live.failure?.scope === scope ? live.failure.message : '';
  const model = conversation.controls.model;
  const { history, loading } = conversation;
  const { control } = conversation;
  const messages = activeCall?.messages?.length
    ? [
        ...conversation.messages,
        ...activeCall.messages.filter(
          ({ id }) => !conversation.messages.some((saved) => saved.id === id),
        ),
      ]
    : conversation.messages;
  const liveNotice = !conversation.files.every(isLiveAttachment)
    ? 'Live calls accept images, PDFs, and plain text files.'
    : conversation.draft.trim().length > 12_000
      ? 'Live messages can be up to 12,000 characters.'
      : undefined;
  const callReady = activeCall?.status === 'live' && !activeCall.posting;
  const historyError = history.error instanceof LocalGatewayUnavailableError ? null : history.error;
  const missing =
    history.error instanceof GatewayHttpError &&
    history.error.status === 404 &&
    history.error.message === 'Not found';
  useEffect(() => {
    if (!conversationId || !missing) return;
    useWorkspaceStore.getState().clearDeletedConversation(gatewayId, agent.id, conversationId);
    onOpenConversation(null);
  }, [agent.id, conversationId, gatewayId, missing, onOpenConversation]);
  const inConversation = conversationId !== null || messages.length > 0;
  useLayoutEffect(() => {
    if (present)
      return registerView({
        scope,
        open: (saved) => onOpenConversation(saved, true),
      });
  }, [present, registerView, scope, onOpenConversation]);
  const { setScroller, setContent, scrollToEnd } = useStickToEnd(messages[0]?.id);

  return (
    <DropZone
      className="flex min-h-0 flex-1 flex-col [--composer-gap:1.375rem]"
      label="Drop files to attach"
      disabled={conversation.working || Boolean(activeCall && !callReady) || note.busy}
      onDrop={conversation.attach}
    >
      <ConversationToolbar sources={inConversation ? conversation.sources : undefined}>
        <ConversationControls
          control={control.data}
          pending={control.pending}
          disabled={conversation.archived || Boolean(activeCall)}
          onUpdate={control.update}
        />
        <ConversationActivityPopover
          control={control.data}
          pending={control.pending}
          error={control.error}
          onUpdate={control.update}
        />
      </ConversationToolbar>
      <ToolbarItem placement="end">
        <div className="order-first flex shrink-0 items-center">
          <LiveVoiceControl
            gatewayId={gatewayId}
            agentId={agent.id}
            active={callingAgent}
            blocked={Boolean(live.call) && !callingAgent}
            disabled={
              !model ||
              (conversationId === null && Boolean(conversation.sources)) ||
              conversation.archived ||
              loading ||
              Boolean(historyError && !history.data) ||
              conversation.working ||
              note.busy
            }
            onShowControls={() => live.endButtonRef.current?.focus()}
            onStart={(selection) => {
              if (!model || note.busy || live.call) return;
              const pane = contentPane?.getBoundingClientRect();
              const center = pane ? ((pane.left + pane.width / 2) / window.innerWidth) * 100 : 50;
              conversation.keepModel();
              void live.start(
                { scope, gatewayId, agentId: agent.id, conversationId, center },
                {
                  ...selection,
                  backend: {
                    provider: model.provider,
                    accountId: model.accountId,
                    modelId: model.modelId,
                  },
                },
              );
            }}
          />
        </div>
      </ToolbarItem>
      <ConversationBody
        conversationId={conversationId}
        agent={agent}
        gatewayId={gatewayId}
        onOpenLink={openConversationLink}
        inConversation={inConversation}
        loading={loading}
        messages={messages}
        activityStatus={conversation.activityStatus}
        historyError={historyError}
        onRetry={() => void history.refetch()}
        setScroller={setScroller}
        setContent={setContent}
      />
      {inConversation && contentPane
        ? createPortal(
            <Veil
              edge="top"
              variants={pageFade}
              className={`top-0 z-1 [--veil:var(--canvas)] in-[[data-workspace-wallpaper]]:[--veil:transparent] ${live.call ? 'h-24' : 'h-16'}`}
            />,
            contentPane,
          )
        : null}
      <PendingConversationRequests
        control={control.data}
        pending={control.pending}
        error={control.error}
        onUpdate={control.update}
      />
      {historyError && !history.data ? null : (
        <ConversationFooter
          gatewayId={gatewayId}
          draftSources={
            !inConversation ? (
              <ChatContextBar
                key={scope}
                disabled={conversation.working || activeHere || note.busy}
                sources={conversation.sources}
                recentSources={conversation.recentSources}
                onSources={conversation.chooseSources}
                onPickFolders={
                  localSources && window.jian?.pickChatFolders
                    ? () => window.jian.pickChatFolders()
                    : undefined
                }
                repositories={repositories}
              />
            ) : null
          }
          microphone={
            <VoiceNoteControl note={note} disabled={Boolean(live.call) || conversation.working} />
          }
          audioError={liveError || note.error}
          audioBusy={Boolean(activeCall && !callReady) || note.busy}
          liveInput={
            activeCall
              ? { canSend: callReady && !liveNotice && !conversation.archived, notice: liveNotice }
              : undefined
          }
          agent={agent}
          conversation={conversation}
          conversationId={conversationId}
          composerFocus={composerFocus}
          onSend={(text, command) => {
            scrollToEnd();
            if (command) {
              conversation.submit(text, command);
            } else if (activeCall) {
              const { draft, files } = conversation;
              void live.sendMessage(scope, text, files).then((sent) => {
                if (sent) conversation.clearSentDraft(draft, files);
              });
            } else conversation.submit(text);
          }}
        />
      )}
    </DropZone>
  );
}
