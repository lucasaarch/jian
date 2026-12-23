'use client';

import { History, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { RenameDialog } from '../../kit';
import { conversationName } from '../../lib/conversation-name';
import { useAgents, useContacts, useProjects, useSessions } from '../../lib/query/agent';
import { useReconnect } from '../../lib/stores/reconnect';
import { useActions } from '../../lib/workspace';
import { useParams } from '../../platform/navigation';
import { useChatActions } from '../chat-actions';
import { DeleteChatDialog } from '../chat-row';
import { WorktreeLoss } from '../worktree-loss';
import { type AppCommand, useCommands } from './registry';

/** What can be done to the chat open: the same as from its row, asking the same before deleting. */
export function ChatCommands({ profileId }: { profileId: string }) {
  const { api, mutate } = useActions();
  const sessions = useSessions();
  const projects = useProjects();
  const contacts = useContacts();
  const profiles = useAgents();
  const actions = useChatActions(profileId);
  const { sessionId } = useParams<{ sessionId?: string }>();
  const [renamingOpen, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const session = sessionId ? sessions.find((item) => item.id === sessionId) : undefined;
  const name = session ? conversationName(session, { projects, contacts, profiles }) : '';
  // A group's or another agent's chat goes by their name, which is not the chat's to change.
  const renaming = session ? actions.renaming(session, contacts) : undefined;
  // What the memo reads of it: the object itself is new on every render.
  const renames = renaming?.what;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the actions read only what they are given when run.
  const commands = useMemo<AppCommand[]>(
    () =>
      session
        ? [
            {
              id: 'reload-chat',
              group: 'Chats',
              title: 'Reload chat',
              detail: name,
              keywords: ['conversation', 'history', 'messages', 'refresh', 'stuck'],
              icon: <History size={15} />,
              run: () => useReconnect.getState().reloadChat(),
            },
            {
              id: 'review-chat',
              group: 'Chats',
              title: 'Review chat for learning',
              detail: name,
              keywords: ['memories', 'skills', 'history'],
              icon: <History size={15} />,
              run: () => {
                void mutate(
                  () => api.reviewHistory(profileId, session.id),
                  'Eligible messages queued for review.',
                );
              },
            },
            {
              id: 'pin-chat',
              group: 'Chats',
              title: session.pinned ? 'Unpin chat' : 'Pin chat',
              detail: name,
              keywords: ['conversation', 'favorite', 'top'],
              icon: session.pinned ? <PinOff size={15} /> : <Pin size={15} />,
              run: () => actions.pin(session),
            },
            ...(renames
              ? [
                  {
                    id: 'rename-chat',
                    group: 'Chats' as const,
                    title: `Rename ${renames}`,
                    detail: name,
                    keywords: ['conversation', 'title', 'name', 'contact'],
                    icon: <Pencil size={15} />,
                    run: () => setRenaming(true),
                  },
                ]
              : []),
            {
              id: 'delete-chat',
              group: 'Chats',
              title: 'Delete chat',
              detail: name,
              danger: true,
              keywords: ['conversation', 'remove', 'trash'],
              icon: <Trash2 size={15} />,
              run: () => setDeleting(true),
            },
          ]
        : [],
    [session, name, renames],
  );
  useCommands('chat', commands);

  if (!session) return null;

  return (
    <>
      {renaming && (
        <RenameDialog
          open={renamingOpen}
          onOpenChange={setRenaming}
          name={name}
          renaming={renaming}
        />
      )}
      <DeleteChatDialog
        open={deleting}
        onOpenChange={setDeleting}
        name={name}
        remove={() => actions.remove(session)}
        loss={<WorktreeLoss profileId={profileId} sessionId={session.id} />}
      />
    </>
  );
}
