import { useQuery } from '@tanstack/react-query';
import { conversationAge, conversationDate } from '../../lib/workspace/conversation-date';
import { conversationsQuery } from '../../queries/conversations';
import { SidebarItem } from './SidebarItem';

interface ConversationLinksProps {
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
  onOpen: (conversationId: string) => void;
  showDates?: boolean;
}

export function ConversationLinks({
  gatewayId,
  agentId,
  conversationId,
  onOpen,
  showDates = false,
}: ConversationLinksProps) {
  const { data, isLoading, isError, refetch } = useQuery(conversationsQuery(gatewayId, agentId));

  return (
    <>
      {data?.map(({ id, title, createdAt }) => {
        const date = showDates ? conversationAge(createdAt) : null;
        return (
          <SidebarItem key={id} current={conversationId === id} onClick={() => onOpen(id)}>
            <span className="min-w-0 flex-1 truncate">{title || 'Untitled'}</span>
            {date ? (
              <time
                dateTime={createdAt}
                title={conversationDate.format(new Date(createdAt))}
                className="shrink-0 text-xs text-muted"
              >
                {date}
              </time>
            ) : null}
          </SidebarItem>
        );
      })}
      {isLoading ? (
        <p role="status" className="px-2.5 py-2 text-xs text-muted">
          Loading conversations…
        </p>
      ) : null}
      {isError ? (
        <button
          type="button"
          className="rounded-lg px-2.5 py-2 text-left text-xs text-muted hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          onClick={() => void refetch()}
        >
          Could not load conversations. Retry
        </button>
      ) : null}
      {data?.length === 0 && !isError ? (
        <p className="px-2.5 py-2 text-xs text-muted">No conversations yet.</p>
      ) : null}
    </>
  );
}
