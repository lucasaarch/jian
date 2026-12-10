import type { GetAgentResponse } from '@jian/protocol';
import { useState } from 'react';
import { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { useHeight } from '../../hooks/chat/useHeight';
import { useStickToEnd } from '../../hooks/chat/useStickToEnd';
import { ConversationBody } from './ConversationBody';
import { ConversationFooter } from './ConversationFooter';

export function AgentPage({
  gatewayId,
  agent,
  conversationId,
  onOpenConversation,
}: {
  gatewayId: string;
  agent: Pick<GetAgentResponse, 'id' | 'name' | 'avatar' | 'description'>;
  conversationId: string | null;
  onOpenConversation: (conversationId: string) => void;
}) {
  const conversation = useAgentConversation(
    gatewayId,
    agent.id,
    conversationId,
    onOpenConversation,
  );
  const { history, loading, messages } = conversation;
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const footerHeight = useHeight(footer);
  const { setScroller, setContent, scrollToEnd } = useStickToEnd(messages[0]?.id);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ConversationBody
        agent={agent}
        loading={loading}
        messages={messages}
        historyError={history.error}
        onRetry={() => void history.refetch()}
        footerHeight={footerHeight}
        setScroller={setScroller}
        setContent={setContent}
      />
      {history.isError && !history.data ? null : (
        <ConversationFooter
          agent={agent}
          conversation={conversation}
          empty={messages.length === 0}
          setFooter={setFooter}
          onSend={(text) => {
            scrollToEnd();
            conversation.submit(text);
          }}
        />
      )}
    </div>
  );
}
