import { Menu } from '@base-ui/react/menu';
import type { ListConversationsResponse } from '@jian/protocol';
import { useMutation } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { useOverlaySelection } from '../../hooks/useOverlaySelection';
import { conversationAge, conversationDate } from '../../lib/workspace/conversation-date';
import { updateConversationMutation } from '../../queries/conversations';
import { useIsTurnActive } from '../../stores/turnActivityStore';
import { ChannelIcon } from '../channels/ChannelIcon';
import { RowContextMenu, rowMenuItem } from '../ui/RowContextMenu';
import { ToolbarButton } from '../ui/ToolbarButton';
import { ConversationDialog, DeleteConversationDialog } from './ConversationDialog';
import { SidebarItem } from './SidebarItem';

const states = {
  idle: { label: 'Idle', color: 'bg-muted' },
  running: { label: 'Running', color: 'bg-info' },
  done: { label: 'Done', color: 'bg-good' },
  pending: { label: 'Waiting for input', color: 'bg-warn' },
} satisfies Record<ListConversationsResponse[number]['status'], { label: string; color: string }>;

export function ConversationRow({
  thread,
  doneUnread,
  gatewayId,
  agentId,
  current,
  compact,
  showDates,
  pinned,
  onTogglePin,
  onOpen,
}: {
  thread: ListConversationsResponse[number];
  doneUnread: boolean;
  gatewayId: string;
  agentId: string;
  current: boolean;
  compact: boolean;
  showDates: boolean;
  pinned: boolean;
  onTogglePin: () => void;
  onOpen: () => void;
}) {
  const dialog = useOverlaySelection<'rename' | 'delete'>();
  const update = useMutation(updateConversationMutation(gatewayId, agentId, thread.id));
  const localActivity = useIsTurnActive(gatewayId, agentId, thread.id);
  const status =
    thread.status === 'pending'
      ? states.pending
      : doneUnread
        ? states.done
        : localActivity || thread.status === 'running'
          ? states.running
          : states.idle;
  const busy = localActivity || thread.status === 'running' || thread.status === 'pending';
  const title = thread.title || 'Untitled';
  const date = showDates ? conversationAge(thread.createdAt) : null;
  const ArchiveIcon = thread.archived ? ArchiveRestore : Archive;
  const PinIcon = pinned ? PinOff : Pin;
  const pinLabel = pinned ? 'Unpin' : 'Pin to top';
  const Dialog = dialog.selection === 'delete' ? DeleteConversationDialog : ConversationDialog;

  return (
    <div className="min-w-0">
      <RowContextMenu
        label={`Actions for ${title}`}
        tooltip="Conversation actions"
        selected={current}
        compact
        className="group/thread relative min-w-0 rounded-control transition-colors hover:bg-thread-hover data-selected:bg-thread-active"
        items={
          <>
            <Menu.Item className={rowMenuItem} onClick={() => dialog.show('rename')}>
              <Pencil size={15} aria-hidden="true" /> Rename…
            </Menu.Item>
            <Menu.Item className={rowMenuItem} onClick={onTogglePin}>
              <PinIcon size={15} aria-hidden="true" /> {pinLabel}
            </Menu.Item>
            <Menu.Item
              className={rowMenuItem}
              disabled={update.isPending || (busy && !thread.archived)}
              onClick={() => update.mutate({ archived: !thread.archived })}
            >
              <ArchiveIcon size={15} aria-hidden="true" /> {thread.archived ? 'Restore' : 'Archive'}
            </Menu.Item>
            <Menu.Separator className="my-1 border-t border-glass-edge" />
            <Menu.Item
              className={`${rowMenuItem} text-bad-ink`}
              disabled={busy || update.isPending}
              onClick={() => dialog.show('delete')}
            >
              <Trash2 size={15} aria-hidden="true" /> Delete…
            </Menu.Item>
          </>
        }
      >
        {(trigger) => (
          <div className="flex min-w-0 items-center">
            <SidebarItem
              current={current}
              compact={compact}
              withBackground={false}
              onClick={onOpen}
              className="group-hover/thread:pr-12 group-has-[:focus-visible]/thread:pr-12 group-data-menu-open/thread:pr-12 pointer-coarse:pr-12"
              aria-description={pinned ? 'Pinned' : undefined}
            >
              <span
                role="img"
                aria-label={status.label}
                title={status.label}
                className={`size-1.5 shrink-0 rounded-full ${status.color}`}
              />
              {thread.channel ? <ChannelIcon compact type={thread.channel} /> : null}
              <span className={`min-w-0 flex-1 truncate ${compact ? 'text-ink' : ''}`}>
                {title}
              </span>
              {pinned || date ? (
                <span className="flex shrink-0 items-center gap-2 group-hover/thread:hidden group-has-[:focus-visible]/thread:hidden group-data-menu-open/thread:hidden pointer-coarse:hidden">
                  {pinned ? <Pin size={11} className="text-muted" aria-hidden="true" /> : null}
                  {date ? (
                    <time
                      dateTime={thread.createdAt}
                      title={conversationDate.format(new Date(thread.createdAt))}
                      className="text-[11px] text-[color-mix(in_oklab,var(--ink)_25%,var(--muted))] tabular-nums"
                    >
                      {date}
                    </time>
                  ) : null}
                </span>
              ) : null}
            </SidebarItem>
            <span className="pointer-events-none absolute inset-y-0 right-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover/thread:pointer-events-auto group-hover/thread:opacity-100 group-has-[:focus-visible]/thread:pointer-events-auto group-has-[:focus-visible]/thread:opacity-100 group-data-menu-open/thread:pointer-events-auto group-data-menu-open/thread:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
              <ToolbarButton
                compact
                icon={PinIcon}
                label={`${pinned ? 'Unpin' : 'Pin'} ${title}`}
                tooltip={pinLabel}
                onClick={onTogglePin}
              />
              {trigger}
            </span>
          </div>
        )}
      </RowContextMenu>
      {update.error ? (
        <p role="alert" className="px-2 py-1 text-xs text-bad">
          {update.error.message}
        </p>
      ) : null}
      {dialog.selection ? (
        <Dialog
          title={title}
          gatewayId={gatewayId}
          agentId={agentId}
          conversationId={thread.id}
          open={dialog.open}
          close={dialog.close}
          onExitComplete={dialog.onExitComplete}
          blocked={busy}
        />
      ) : null}
    </div>
  );
}
