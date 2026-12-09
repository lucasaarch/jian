import type { AgentSummary, ThreadSummary } from '@jian/protocol';
import { LoaderCircle, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { useGroups } from '../../hooks/useGroups';
import type { Activity } from '../../lib/activity';
import { groupsOf, membersOf } from '../../lib/groups';
import { isActive } from '../../lib/thread';
import { isUnread, useSeenStore } from '../../stores/seenStore';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { RenameDialog } from '../RenameDialog';
import { GroupDialog } from './GroupDialog';
import { SidebarGroup } from './SidebarGroup';
import { SidebarItem } from './SidebarItem';

type Asking =
  | { name: 'new' }
  | { name: 'rename' | 'members' | 'delete'; group: ThreadSummary }
  | null;

/** The conversations the owner has with several of their agents, under the agents. */
export function GroupList({
  gatewayUrl,
  agents,
  activity,
  openId,
  onOpen,
  onClosed,
}: {
  gatewayUrl: string;
  agents: AgentSummary[];
  activity: Activity;
  /** The group that is open. */
  openId: string | undefined;
  onOpen: (groupId: string) => void;
  /** The open group was put away. */
  onClosed: () => void;
}) {
  const since = useSeenStore((store) => store.since);
  const seen = useSeenStore((store) => store.seen);
  const unread = (thread: ThreadSummary) => isUnread({ since, seen }, thread);
  const { create, rename, remove, setMembers } = useGroups(gatewayUrl);
  const [asking, setAsking] = useState<Asking>(null);
  const close = () => setAsking(null);
  const groups = groupsOf(activity.threads);
  const group = asking && asking.name !== 'new' ? asking.group : undefined;

  return (
    <SidebarGroup
      title="Groups"
      className="pt-2"
      action={
        <button
          type="button"
          aria-label="New group"
          title="New group"
          onClick={() => setAsking({ name: 'new' })}
          className="grid size-7 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      }
    >
      {groups.map((item) => {
        const working = activity.runs.some((run) => run.threadId === item.id && isActive(run));
        const news = !working && item.id !== openId && unread(item);
        return (
          <div
            key={item.id}
            className="group/group relative rounded-xl transition-colors hover:bg-glass-hover has-aria-[current=page]:bg-glass-press"
          >
            <SidebarItem
              current={item.id === openId}
              onClick={() => onOpen(item.id)}
              className="pr-2 pl-2 group-hover/group:text-ink"
            >
              <Users size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
              <span
                className={`min-w-0 flex-1 truncate group-focus-within/group:pr-8 group-hover/group:pr-8 pointer-coarse:pr-8 ${news ? 'font-medium text-ink' : ''}`}
              >
                {item.title || 'Untitled group'}
              </span>
              {working ? (
                <>
                  <LoaderCircle
                    size={13}
                    aria-hidden="true"
                    className="shrink-0 animate-spin group-focus-within/group:hidden group-hover/group:hidden motion-reduce:animate-none pointer-coarse:mr-8"
                  />
                  <span className="sr-only">working</span>
                </>
              ) : news ? (
                <>
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full bg-accent group-focus-within/group:hidden group-hover/group:hidden pointer-coarse:mr-8"
                  />
                  <span className="sr-only">unread</span>
                </>
              ) : null}
            </SidebarItem>
            <div className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 transition-opacity group-focus-within/group:opacity-100 group-hover/group:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
              <ActionMenu
                label={`Actions of ${item.title || 'the group'}`}
                small
                actions={[
                  {
                    label: 'Rename',
                    icon: Pencil,
                    onSelect: () => setAsking({ name: 'rename', group: item }),
                  },
                  {
                    label: 'Members',
                    icon: Users,
                    onSelect: () => setAsking({ name: 'members', group: item }),
                  },
                  {
                    label: 'Delete',
                    icon: Trash2,
                    danger: true,
                    divided: true,
                    onSelect: () => setAsking({ name: 'delete', group: item }),
                  },
                ]}
              />
            </div>
          </div>
        );
      })}

      <GroupDialog
        open={asking?.name === 'new'}
        title="New group"
        naming
        agents={agents}
        action="Create"
        busy={create.isPending}
        onOpenChange={(open) => !open && close()}
        onSubmit={({ name, agentIds }) =>
          create.mutate(
            { title: name, agentIds },
            {
              onSuccess: (made) => {
                close();
                onOpen(made.id);
              },
            },
          )
        }
      />
      <GroupDialog
        key={group?.id}
        open={asking?.name === 'members'}
        title="Members"
        agents={agents}
        chosen={group ? membersOf(group, agents).map(({ id }) => id) : []}
        action="Save"
        busy={setMembers.isPending}
        onOpenChange={(open) => !open && close()}
        onSubmit={({ agentIds }) => {
          if (!group) return;
          setMembers.mutate({ id: group.id, agentIds }, { onSuccess: close });
        }}
      />
      <RenameDialog
        open={asking?.name === 'rename'}
        title="Rename group"
        name={group?.title ?? ''}
        maxLength={120}
        busy={rename.isPending}
        onOpenChange={(open) => !open && close()}
        onRename={(title) => group && rename.mutate({ id: group.id, title }, { onSuccess: close })}
      />
      <ConfirmDialog
        open={asking?.name === 'delete'}
        title="Delete group"
        text={`${group?.title || 'This group'} is put away for everyone in it. The agents keep their own memories.`}
        action="Delete"
        busy={remove.isPending}
        onOpenChange={(open) => !open && close()}
        onConfirm={() =>
          group &&
          remove.mutate(group.id, {
            onSuccess: () => {
              close();
              if (group.id === openId) onClosed();
            },
          })
        }
      />
    </SidebarGroup>
  );
}
