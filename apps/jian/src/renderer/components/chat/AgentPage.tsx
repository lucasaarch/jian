import type { GetAgentResponse } from '@jian/protocol';
import { useIsPresent } from 'motion/react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { GatewayHttpError, LocalGatewayUnavailableError } from '../../api/errors';
import { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { useHeight } from '../../hooks/chat/useHeight';
import { useLiveVoice } from '../../hooks/chat/useLiveVoice';
import { useProjectRepositories } from '../../hooks/chat/useProjectRepositories';
import { useStickToEnd } from '../../hooks/chat/useStickToEnd';
import { useVoiceNote } from '../../hooks/chat/useVoiceNote';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useShell } from '../shell/shellContext';
import { ToolbarItem } from '../shell/slots';
import { Veil } from '../ui/Veil';
import { ChatContextBar, type ChatGateway } from './ChatContextBar';
import { ConversationBody } from './ConversationBody';
import { ConversationFooter } from './ConversationFooter';
import { DropZone } from './DropZone';
import { LiveVoiceControl } from './LiveVoiceControl';
import { VoiceNoteControl } from './VoiceNoteControl';

export function AgentPage({
  gatewayId,
  agent,
  conversationId,
  composerFocus,
  initialDraft,
  gateways = [],
  onGateway,
  onOpenConversation,
}: {
  gatewayId: string;
  agent: Pick<GetAgentResponse, 'id' | 'name' | 'avatar' | 'role'>;
  conversationId: string | null;
  composerFocus: number;
  initialDraft?: string;
  gateways?: readonly ChatGateway[];
  onGateway?: (gatewayId: string, agentId: string, draft: string) => void;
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
  const [repositoriesOpen, setRepositoriesOpen] = useState(false);
  const repositories = useProjectRepositories(gatewayId, repositoriesOpen);
  const scope = JSON.stringify([gatewayId, agent.id, conversationId]);
  const present = useIsPresent();
  const live = useLiveVoice();
  const { registerView } = live;
  const { body: contentPane } = useShell().columns.content;
  const note = useVoiceNote(conversation.attach, scope);
  const origin = live.call?.origin;
  const activeHere = origin?.scope === scope;
  const callingAgent = origin?.gatewayId === gatewayId && origin.agentId === agent.id;
  const liveError = live.failure?.scope === scope ? live.failure.message : '';
  const model = conversation.controls.model;
  const { history, loading, messages } = conversation;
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
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const footerHeight = useHeight(footer);
  const { setScroller, setContent, scrollToEnd } = useStickToEnd(messages[0]?.id);

  return (
    <DropZone
      className="flex min-h-0 flex-1 flex-col [--composer-gap:1.375rem]"
      label="Drop files to attach"
      disabled={conversation.working || activeHere || note.busy}
      onDrop={conversation.attach}
    >
      {onGateway ? (
        <ToolbarItem placement="start">
          <ChatContextBar
            gatewayId={gatewayId}
            gateways={gateways}
            saved={conversationId !== null}
            disabled={conversation.working || activeHere || note.busy}
            project={conversation.project}
            onProject={conversation.chooseProject}
            gatewayLocked={Boolean(conversation.files.length)}
            onGateway={(gateway, agent) => onGateway(gateway, agent, conversation.draft)}
            onPickFolder={
              gateways.some((gateway) => gateway.id === gatewayId && gateway.local) &&
              window.jian?.pickProjectFolder
                ? () => window.jian.pickProjectFolder()
                : undefined
            }
            repositories={repositories}
            onRepositoryOpen={setRepositoriesOpen}
          />
        </ToolbarItem>
      ) : null}
      <ToolbarItem placement="end">
        <div className="order-first flex shrink-0 items-center">
          <LiveVoiceControl
            gatewayId={gatewayId}
            agentId={agent.id}
            active={callingAgent}
            blocked={Boolean(live.call) && !callingAgent}
            disabled={
              !model ||
              (conversationId === null && Boolean(conversation.project)) ||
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
        agent={agent}
        gatewayId={gatewayId}
        inConversation={inConversation}
        loading={loading}
        messages={messages}
        activityStatus={conversation.activityStatus}
        historyError={historyError}
        onRetry={() => void history.refetch()}
        footerHeight={footerHeight}
        setScroller={setScroller}
        setContent={setContent}
      />
      {inConversation ? (
        <Veil
          edge="top"
          className={`-top-(--toolbar) z-1 [--veil:var(--canvas)] ${live.call ? 'h-24' : 'h-16'}`}
        />
      ) : null}
      {historyError && !history.data ? null : (
        <ConversationFooter
          microphone={
            <VoiceNoteControl note={note} disabled={Boolean(live.call) || conversation.working} />
          }
          audioError={liveError || note.error}
          audioBusy={activeHere || note.busy}
          agent={agent}
          conversation={conversation}
          empty={!inConversation}
          setFooter={setFooter}
          composerFocus={composerFocus}
          onSend={(text) => {
            scrollToEnd();
            conversation.submit(text);
          }}
        />
      )}
    </DropZone>
  );
}
