import type { GetAgentResponse } from '@jian/protocol';
import { useState } from 'react';
import { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { useHeight } from '../../hooks/chat/useHeight';
import { useStickToEnd } from '../../hooks/chat/useStickToEnd';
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
  onOpenConversation: (conversationId: string) => void;
}) {
  const conversation = useAgentConversation(
    gatewayId,
    agent.id,
    conversationId,
    onOpenConversation,
  );
  const { history, loading, messages } = conversation;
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
        inConversation={inConversation}
        loading={loading}
        messages={messages}
        historyError={history.error}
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
            status={conversation.status}
          />
        </>
      ) : null}
      {history.isError && !history.data ? null : (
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
