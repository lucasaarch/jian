import { useQuery } from '@tanstack/react-query';
import { Archive, ChevronRight, LoaderCircle } from 'lucide-react';
import { useId, useState } from 'react';
import { conversationsQuery } from '../../queries/conversations';
import { toggleConversationPin, useConversationPins } from '../../stores/conversationPinsStore';
import { completionTime, useSeenCompletions } from '../../stores/conversationReadStore';
import { ConversationRow } from './ConversationRow';
import { SidebarDisclosure } from './SidebarDisclosure';
import { SidebarItem } from './SidebarItem';
import { SidebarReorderItem } from './SidebarReorderItem';

interface ConversationLinksProps {
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
  onOpen: (conversationId: string) => void;
  showDates?: boolean;
  compact?: boolean;
}

export function ConversationLinks({
  gatewayId,
  agentId,
  conversationId,
  onOpen,
  showDates = false,
  compact = false,
}: ConversationLinksProps) {
  const { data, isLoading, isError, refetch } = useQuery(conversationsQuery(gatewayId, agentId));
  const archiveId = useId();
  const [showArchive, setShowArchive] = useState<boolean>();
  const pins = useConversationPins(gatewayId, agentId);
  const seen = useSeenCompletions(gatewayId, agentId);
  const byId = new Map(data?.map((thread) => [thread.id, thread]));
  const pinSet = new Set(pins);
  const threads = [
    ...pins.flatMap((id) => {
      const thread = byId.get(id);
      return thread ? [thread] : [];
    }),
    ...(data?.filter(({ id }) => !pinSet.has(id)) ?? []),
  ];
  const active = threads.filter(({ archived }) => !archived);
  const archived = threads.filter(({ archived }) => archived);
  const currentIsArchived = archived.some(({ id }) => id === conversationId);
  const archiveOpen = showArchive ?? currentIsArchived;
  function render(list: typeof threads) {
    const orderKey = JSON.stringify(list.map(({ id }) => id));
    return list.map((thread) => (
      <SidebarReorderItem key={thread.id} orderKey={orderKey}>
        <ConversationRow
          thread={thread}
          doneUnread={thread.status === 'done' && (seen[thread.id] ?? '') < completionTime(thread)}
          gatewayId={gatewayId}
          agentId={agentId}
          current={conversationId === thread.id}
          compact={compact}
          showDates={showDates}
          pinned={pinSet.has(thread.id)}
          onTogglePin={() => toggleConversationPin(gatewayId, agentId, thread.id)}
          onOpen={() => onOpen(thread.id)}
        />
      </SidebarReorderItem>
    ));
  }
  const noticeSpacing = compact ? 'flex min-h-7 items-center px-2 py-0.5' : 'px-2.5 py-2';

  return (
    <>
      {render(active)}
      {archived.length ? (
        <>
          <SidebarItem
            compact={compact}
            icon={Archive}
            onClick={() => setShowArchive(!archiveOpen)}
            aria-expanded={archiveOpen}
            aria-controls={archiveId}
          >
            <span className="flex-1">Archived chats</span>
            <ChevronRight
              size={13}
              aria-hidden="true"
              className={`motion-safe:transition-transform ${archiveOpen ? 'rotate-90' : ''}`}
            />
          </SidebarItem>
          <SidebarDisclosure id={archiveId} open={archiveOpen}>
            <div className="grid min-w-0 gap-px">{render(archived)}</div>
          </SidebarDisclosure>
        </>
      ) : null}
      {isLoading ? (
        <p role="status" className={`${noticeSpacing} text-xs text-muted`}>
          {compact ? (
            <>
              <LoaderCircle size={13} aria-hidden="true" className="motion-safe:animate-spin" />
              <span className="sr-only">Loading conversations…</span>
            </>
          ) : (
            'Loading conversations…'
          )}
        </p>
      ) : null}
      {isError ? (
        <button
          type="button"
          className={`${noticeSpacing} rounded-lg text-left text-xs text-muted hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent`}
          onClick={() => void refetch()}
        >
          Could not load conversations. Retry
        </button>
      ) : null}
      {data?.length === 0 && !isError ? (
        <p className={`${noticeSpacing} text-xs text-muted`}>No conversations yet.</p>
      ) : null}
    </>
  );
}
