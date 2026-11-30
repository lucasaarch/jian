import type { MessageView, RunView, ThreadSummary } from '@jian/protocol';
import { isActive, withRun } from './thread';

/** What goes on in every conversation, as the sidebar shows it. */
export interface Activity {
  threads: ThreadSummary[];
  /** The newest first. */
  runs: RunView[];
}

/** A conversation apart from the agent's home, shown while there is something to see in it. */
export interface Work {
  thread: ThreadSummary;
  state: 'working' | 'failed' | 'idle';
  unread: boolean;
}

/** A thread put in, or brought up to date. An older account of it does not undo a newer one. */
export function withThread(threads: ThreadSummary[], thread: ThreadSummary): ThreadSummary[] {
  const known = threads.find(({ id }) => id === thread.id);
  if (!known) return [thread, ...threads];
  const later = (known.lastMessageAt ?? '') > (thread.lastMessageAt ?? '') ? known : thread;
  return threads.map((item) =>
    item === known ? { ...thread, lastMessageAt: later.lastMessageAt } : item,
  );
}

export const withMessage = (threads: ThreadSummary[], message: MessageView): ThreadSummary[] => {
  const thread = threads.find(({ id }) => id === message.threadId);
  return thread ? withThread(threads, { ...thread, lastMessageAt: message.createdAt }) : threads;
};

/** A fresh reading over what was held: a run or a message heard meanwhile is not taken back. */
export const refreshedActivity = (held: Activity | undefined, read: Activity): Activity => ({
  threads: (held?.threads ?? []).reduce((all, thread) => {
    const known = all.find(({ id }) => id === thread.id);
    return known ? withThread(all, { ...known, lastMessageAt: thread.lastMessageAt }) : all;
  }, read.threads),
  runs: (held?.runs ?? []).reduce(withRun, read.runs),
});

/** The runs an agent is at, wherever that is: in its home, in a group, as its own subagent. */
export const runsOf = ({ runs }: Activity, agentId: string) =>
  runs.filter((run) => run.agentId === agentId && isActive(run));

/** How an agent's last try in a conversation ended, or how it goes. */
export const latestRun = ({ runs }: Activity, agentId: string, threadId: string | undefined) =>
  runs.find((run) => run.agentId === agentId && run.threadId === threadId);

/** The conversations an agent has with the person apart from its home, the newest first. */
export const workThreadsOf = ({ threads }: Activity, agentId: string, homeId: string) =>
  threads
    .filter(
      ({ id, kind, parentThreadId, participants }) =>
        kind === 'dm' &&
        id !== homeId &&
        !parentThreadId &&
        participants.some((who) => who.kind === 'agent' && who.id === agentId),
    )
    .sort((a, b) => b.seq - a.seq);

/** What an agent has going apart from its home. `open` is there while it is looked at. */
export function worksOf(
  activity: Activity,
  agentId: string,
  homeId: string,
  open: string | undefined,
  isUnread: (thread: ThreadSummary) => boolean,
): Work[] {
  return activity.threads
    .filter(
      ({ id, kind, parentThreadId, participants }) =>
        kind === 'dm' &&
        id !== homeId &&
        (!parentThreadId || id === open) &&
        participants.some((who) => who.kind === 'agent' && who.id === agentId),
    )
    .map((thread): Work => {
      const run = latestRun(activity, agentId, thread.id);
      return {
        thread,
        state: run && isActive(run) ? 'working' : run?.state === 'failed' ? 'failed' : 'idle',
        unread: isUnread(thread),
      };
    })
    .filter(({ thread, state, unread }) => state === 'working' || unread || thread.id === open)
    .sort((a, b) => a.thread.seq - b.thread.seq);
}
