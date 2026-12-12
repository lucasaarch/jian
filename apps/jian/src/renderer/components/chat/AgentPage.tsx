import type { GetAgentResponse } from '@jian/protocol';
import { useEffect, useState } from 'react';
import { GatewayHttpError, LocalGatewayUnavailableError } from '../../api/errors';
import { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { useHeight } from '../../hooks/chat/useHeight';
import { useStickToEnd } from '../../hooks/chat/useStickToEnd';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Veil } from '../ui/Veil';
import { ConversationAgentHeader } from './ConversationAgentHeader';
import { ConversationBody } from './ConversationBody';
import { ConversationFooter } from './ConversationFooter';
import { DropZone } from './DropZone';

export function AgentPage({
  gatewayId,
  agent,
  conversationId,
  composerFocus,
  onOpenConversation,
}: {
  gatewayId: string;
  agent: Pick<GetAgentResponse, 'id' | 'name' | 'avatar' | 'role'>;
  conversationId: string | null;
  composerFocus: number;
  onOpenConversation: (conversationId: string | null, fromNewChat?: boolean) => void;
}) {
  const conversation = useAgentConversation(
    gatewayId,
    agent.id,
    conversationId,
    composerFocus,
    onOpenConversation,
  );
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
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const footerHeight = useHeight(footer);
  const { setScroller, setContent, scrollToEnd } = useStickToEnd(messages[0]?.id);

  return (
    <DropZone
      className="flex min-h-0 flex-1 flex-col [--composer-gap:1.375rem]"
      label="Drop files to attach"
      disabled={conversation.working}
      onDrop={conversation.attach}
    >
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
        <>
          <Veil
            edge="top"
            className="-top-(--toolbar) z-1 h-[calc(var(--toolbar)+5rem)] [--veil:var(--canvas)]"
          />
          <ConversationAgentHeader
            agent={agent}
            mood={
              conversation.talking
                ? 'talking'
                : conversation.working
                  ? 'thinking'
                  : conversation.error
                    ? 'down'
                    : 'idle'
            }
          />
        </>
      ) : null}
      {historyError && !history.data ? null : (
        <ConversationFooter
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
