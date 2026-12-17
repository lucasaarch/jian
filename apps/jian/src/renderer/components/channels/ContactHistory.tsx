import type { GetAgentResponse } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import { useContext, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useConversationControl } from '../../hooks/chat/useConversationControl';
import { useOpenConversationLink } from '../../hooks/chat/useOpenConversationLink';
import { useStickToEnd } from '../../hooks/chat/useStickToEnd';
import { useChannelBrowser } from '../../hooks/chat/useTurnBrowser';
import { thinkingStatus } from '../../lib/chat/activity';
import { historyRows } from '../../lib/chat/messages';
import { conversationMessagesQuery } from '../../queries/conversations';
import { ConversationToolbar } from '../chat/ChatContextBar';
import { ConversationActivityPopover } from '../chat/ConversationActivityPopover';
import { ConversationBody } from '../chat/ConversationBody';
import { ConversationControls } from '../chat/ConversationControls';
import { useShell } from '../shell/shellContext';
import { ToolbarItem } from '../shell/slots';
import { Veil } from '../ui/Veil';
import { WorkspacePageFade } from '../workspace/WorkspacePages';
import { ChannelIcon } from './ChannelIcon';
import { ChannelModelControls } from './ChannelModelControls';
import { channelTypeLabel } from './channelLabels';

export function ContactHistory({
  agent,
  gatewayId,
  channel,
  title,
  conversationId,
  composerFocus,
  lastCompletedAt,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar' | 'id'>;
  gatewayId: string;
  channel: 'telegram' | 'whatsapp';
  title: string;
  conversationId: string;
  composerFocus: number;
  lastCompletedAt?: string;
}) {
  const control = useConversationControl(gatewayId, agent.id, conversationId, false, composerFocus);
  const working = Boolean(control.data?.runId);
  useChannelBrowser(gatewayId, agent.id, conversationId, composerFocus, working);
  const history = useQuery({
    ...conversationMessagesQuery(gatewayId, agent.id, conversationId),
    refetchInterval: working ? 1100 : lastCompletedAt ? false : 10000,
  });
  // The sidebar already polls summaries. Only download an idle transcript when a turn ends.
  const revision = control.data?.runId ?? lastCompletedAt;
  const previous = useRef(revision);
  const { refetch } = history;
  useEffect(() => {
    if (previous.current === revision) return;
    previous.current = revision;
    void refetch();
  }, [revision, refetch]);
  const rows = useMemo(() => historyRows(history.data), [history.data]);
  const { setScroller, setContent } = useStickToEnd(rows[0]?.id);
  const pane = useShell().columns.content.body;
  const openConversationLink = useOpenConversationLink({
    gatewayId,
    agentId: agent.id,
    conversationId,
  });
  const fade = useContext(WorkspacePageFade);
  return (
    <div className="flex min-h-0 flex-1 flex-col [--composer-gap:1.5rem]">
      <ConversationToolbar>
        <div className="mr-1 flex min-w-0 items-center gap-2 text-sm">
          <ChannelIcon type={channel} compact />
          <span className="truncate" title={channelTypeLabel(channel)}>
            {title}
          </span>
        </div>
        <ConversationControls
          control={control.data}
          pending={control.pending}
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
        <ChannelModelControls gatewayId={gatewayId} agentId={agent.id} control={control} />
      </ToolbarItem>
      <ConversationBody
        conversationId={conversationId}
        agent={agent}
        gatewayId={gatewayId}
        onOpenLink={openConversationLink}
        inConversation
        loading={history.isPending}
        messages={rows}
        activityStatus={working ? thinkingStatus : ''}
        historyError={history.error}
        onRetry={() => void history.refetch()}
        setScroller={setScroller}
        setContent={setContent}
      />
      {pane
        ? createPortal(
            <Veil edge="top" variants={fade} className="top-0 z-1 h-16 [--veil:var(--canvas)]" />,
            pane,
          )
        : null}
    </div>
  );
}
