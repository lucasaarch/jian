import type {
  ActivityKind,
  AgentModelView,
  AttachmentView,
  DeltaPayload,
  MessageView,
  RunView,
  SubagentView,
} from '@jian/protocol';
import {
  type QueryClient,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useEffectEvent } from 'react';
import { toast } from 'sonner';
import { type Activity, refreshedActivity, withMessage, withThread } from '../lib/activity';
import { type MachineChoice, workOn } from '../lib/machines';
import { preferredModel } from '../lib/models';
import { answerKey, isAnswerKey } from '../lib/questions';
import {
  activeRun,
  isActive,
  isLastSaid,
  refreshed,
  type ThreadData,
  unanswered,
  withMessages,
  withRun,
} from '../lib/thread';
import { onOpenThread, runEnded } from '../platform/desktop';
import { followThreads } from '../platform/gatewaySocket';
import {
  compactThread,
  deleteMessage,
  editMessage,
  listCurrentRuns,
  listMessages,
  listModels,
  listRuns,
  listSubagents,
  listThreads,
  openHome,
  postMessage,
  readAgentModel,
  readContext,
  readThreadSummary,
  saveAgentModel,
  setThreadMachine,
  startRun,
  stopRun,
  stopSubagent,
} from '../platform/threadsApi';
import { isTalking, useChatStore } from '../stores/chatStore';
import { useSeenStore } from '../stores/seenStore';
import { keys, messageOf } from './threadKeys';
import { useTauri } from './useTauri';

/** What ends only by being told so. */
const isGoingOn = (kind: ActivityKind | undefined) => kind === 'summarizing' || kind === 'retrying';

/** How many deltas there have been at all, for the same reason. */
let heardInAll = 0;

async function readActivity(client: QueryClient, url: string): Promise<Activity> {
  for (let attempt = 0; ; attempt += 1) {
    const before = heardInAll;
    const [page, { items: runs }] = await Promise.all([listThreads(url), listCurrentRuns(url)]);
    const known = new Set(page.items.map(({ id }) => id));
    const missing = new Set(
      runs.flatMap((run) => (isActive(run) && !known.has(run.threadId) ? [run.threadId] : [])),
    );
    // shortcut: what is unread in a conversation older than the newest hundred is not shown until
    // something happens in it; page the list if anyone has that many at once.
    // One that cannot be read is left out, and takes nothing else with it.
    const read = await Promise.allSettled([...missing].map((id) => readThreadSummary(url, id)));
    const older = read.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []));
    const held = client.getQueryData<Activity>(keys.activity(url));
    if (!held && before !== heardInAll && attempt < 3) continue;
    return refreshedActivity(held, { threads: [...page.items, ...older], runs });
  }
}

/** What a delta changes in what the sidebar shows. */
function noteActivity(client: QueryClient, url: string, delta: DeltaPayload) {
  if (
    delta.type !== 'message.created' &&
    delta.type !== 'thread.updated' &&
    delta.type !== 'run.updated'
  )
    return;
  heardInAll += 1;
  const key = keys.activity(url);
  const data = client.setQueryData<Activity>(key, (held) => {
    if (!held) return held;
    if (delta.type === 'message.created')
      return { ...held, threads: withMessage(held.threads, delta) };
    if (delta.type === 'thread.updated')
      return { ...held, threads: withThread(held.threads, delta) };
    return { ...held, runs: withRun(held.runs, delta) };
  });
  const id = delta.type === 'thread.updated' ? delta.id : delta.threadId;
  const gone = delta.type === 'thread.updated' && delta.archived;
  if (data && !gone && !data.threads.some((thread) => thread.id === id))
    void client.invalidateQueries({ queryKey: key });
}

/** How many deltas each thread has had: a reading that some came in on may have missed them. */
const heard = new Map<string, number>();
/** The messages a run was asked for again, so one the agent leaves unanswered is asked for once. */
const askedAgain = new Set<string>();

async function readThread(client: QueryClient, url: string, id: string): Promise<ThreadData> {
  for (let attempt = 0; ; attempt += 1) {
    const before = heard.get(id) ?? 0;
    const [page, runs] = await Promise.all([listMessages(url, id, null), listRuns(url, id)]);
    const held = client.getQueryData<ThreadData>(keys.thread(url, id));
    // What was heard with nothing to put it in is only in a later reading.
    if (!held && before !== (heard.get(id) ?? 0) && attempt < 3) continue;
    return refreshed(held, { messages: page.items, older: page.nextCursor, runs: runs.items });
  }
}

function change(
  client: QueryClient,
  url: string,
  id: string,
  by: (data: ThreadData) => ThreadData,
): ThreadData | undefined {
  heard.set(id, (heard.get(id) ?? 0) + 1);
  return client.setQueryData<ThreadData>(keys.thread(url, id), (data) => data && by(data));
}

function putRun(client: QueryClient, url: string, run: RunView) {
  client.setQueryData<Activity>(
    keys.activity(url),
    (held) => held && { ...held, runs: withRun(held.runs, run) },
  );
  return change(client, url, run.threadId, (data) => ({ ...data, runs: withRun(data.runs, run) }));
}

function putSubagent(client: QueryClient, url: string, subagent: SubagentView) {
  const key = keys.subagents(url, subagent.parentThreadId);
  const held = client.setQueryData<SubagentView[]>(
    key,
    (all) => all && [subagent, ...all.filter(({ threadId }) => threadId !== subagent.threadId)],
  );
  // Heard before they were read: the reading under way may not have it.
  if (!held) void client.invalidateQueries({ queryKey: key });
}

function apply(client: QueryClient, url: string, delta: DeltaPayload) {
  const chat = useChatStore.getState();
  noteActivity(client, url, delta);
  switch (delta.type) {
    case 'message.created':
    case 'message.updated': {
      change(client, url, delta.threadId, (data) => ({
        ...data,
        messages: withMessages(data.messages, [delta]),
      }));
      if (delta.author.kind === 'agent' && delta.type === 'message.created') {
        chat.voice(delta.threadId, delta.id);
        // Each step of it was a call to the model.
        void client.invalidateQueries({
          queryKey: keys.context(url, delta.threadId, delta.author.id ?? ''),
        });
      }
      if (delta.clientKey) chat.take(delta.threadId, delta.clientKey);
      break;
    }
    case 'run.left':
      // The server chose it: which runs are worth a notice is not for the panel to guess.
      if (isTauri())
        runEnded(delta).catch((error: unknown) => console.error('The host was not told.', error));
      break;
    case 'subagent.updated':
      putSubagent(client, url, delta);
      break;
    case 'run.delta':
      if (delta.restarted) chat.hush(delta.threadId);
      else chat.speak(delta.threadId, delta.text);
      break;
    case 'artifact.created':
    case 'artifact.updated':
    case 'artifact.version':
    case 'artifact.deleted':
    case 'artifact.folders.updated':
      void client.invalidateQueries({ queryKey: keys.artifacts(url) });
      break;
    case 'machine':
      void client.invalidateQueries({ queryKey: keys.machines(url) });
      break;
    case 'skill.updated':
    case 'skill.deleted':
      void client.invalidateQueries({ queryKey: keys.skills(url) });
      break;
    case 'agent.activity':
      if (delta.kind === 'doing') {
        chat.task(delta.threadId, delta.text);
        break;
      }
      chat.note(delta.threadId, delta.kind);
      if (delta.kind === 'summarized')
        void client.invalidateQueries({
          queryKey: keys.context(url, delta.threadId, delta.agentId),
        });
      break;
    case 'run.updated': {
      void client.invalidateQueries({ queryKey: keys.context(url, delta.threadId, delta.agentId) });
      const data = putRun(client, url, delta);
      if (isActive(delta)) break;
      // It may have kept one, or been one that ran.
      void client.invalidateQueries({ queryKey: keys.schedules(url, delta.agentId) });
      // Stopped half way, what it was saying is no message, and what it was at does not end.
      if (isTalking(chat.speech[delta.threadId])) chat.hush(delta.threadId);
      chat.task(delta.threadId, null);
      if (isGoingOn(chat.doing[delta.threadId])) chat.note(delta.threadId, null);
      // It ended just as someone wrote: the gateway gave that message to this run, unread.
      const missed = data && !activeRun(data) ? unanswered(data) : undefined;
      if (missed && !askedAgain.has(missed.id)) {
        askedAgain.add(missed.id);
        startRun(url, delta.threadId, delta.agentId)
          .then((run) => putRun(client, url, run))
          .catch((error: unknown) => toast.error(messageOf(error)));
      }
      break;
    }
  }
}

/** Keeps every thread the panel holds as the gateway has it, for as long as it is mounted. */
export function useLiveThreads(gatewayUrl: string) {
  const client = useQueryClient();

  useEffect(
    () =>
      followThreads(gatewayUrl, {
        onDelta: (delta) => apply(client, gatewayUrl, delta),
        onResync: () => {
          const chat = useChatStore.getState();
          chat.hush();
          for (const threadId of Object.keys(chat.doing)) chat.note(threadId, null);
          for (const threadId of Object.keys(chat.tasks)) chat.task(threadId, null);
          void client.invalidateQueries({ queryKey: keys.threads(gatewayUrl) });
          void client.invalidateQueries({ queryKey: keys.artifacts(gatewayUrl) });
          void client.invalidateQueries({ queryKey: keys.machines(gatewayUrl) });
          void client.invalidateQueries({ queryKey: keys.skills(gatewayUrl) });
        },
        onConnection: (connection) => useChatStore.getState().setConnection(connection),
      }),
    [client, gatewayUrl],
  );
}

const homeQuery = (url: string, agentId: string) => ({
  queryKey: keys.home(url, agentId),
  queryFn: () => openHome(url, agentId),
  // The oldest chat stays the oldest.
  staleTime: Number.POSITIVE_INFINITY,
});

/** Makes a new agent's home at once: the first direct chat with it is its home for good. */
export const prepareHome = (client: QueryClient, url: string, agentId: string) =>
  client.prefetchQuery(homeQuery(url, agentId));

export function useHome(gatewayUrl: string, agentId: string) {
  return useQuery(homeQuery(gatewayUrl, agentId));
}

/** The home of each agent, by the agent's id, as far as they are known. */
export const useHomes = (gatewayUrl: string, agentIds: string[]) =>
  useQueries({
    queries: agentIds.map((id) => homeQuery(gatewayUrl, id)),
    combine: (homes) => new Map(homes.map(({ data }, at) => [agentIds[at], data])),
  });

/** Leads to the conversation the person asked for in what the system told of it. */
export function useNotices(gatewayUrl: string, onOpen: (place: string) => void) {
  const { tauri } = useTauri();
  const client = useQueryClient();
  const open = useEffectEvent(async (agentId: string, threadId: string) => {
    // Its home goes by the agent alone. Not known to be it, it is found all the same.
    const home = await client.fetchQuery(homeQuery(gatewayUrl, agentId)).catch(() => undefined);
    onOpen(home?.id === threadId ? agentId : `${agentId}/${threadId}`);
  });

  useEffect(() => {
    if (!tauri) return;
    const listening = onOpenThread(({ agentId, threadId }) => void open(agentId, threadId));
    listening.catch((error: unknown) => {
      console.error('Could not hear of the notifications that are opened.', error);
    });
    return () => void listening.then((stop) => stop()).catch(() => {});
  }, [tauri]);
}

/** What goes on in every conversation. Kept up to date by {@link useLiveThreads}. */
export function useActivity(gatewayUrl: string) {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: keys.activity(gatewayUrl),
    queryFn: () => readActivity(client, gatewayUrl),
    staleTime: Number.POSITIVE_INFINITY,
  });
  return data;
}

/** Counts as read what is said in the conversation in front of the person, while they can see it. */
export function useLooking(gatewayUrl: string, agentId = '', openThreadId?: string) {
  const { data: home } = useQuery({ ...homeQuery(gatewayUrl, agentId), enabled: agentId !== '' });
  const id = openThreadId ?? home?.id;
  const thread = useActivity(gatewayUrl)?.threads.find((item) => item.id === id);
  const lastMessageAt = thread?.lastMessageAt ?? null;

  useEffect(() => {
    if (!id) return;
    const look = () => {
      if (document.visibilityState === 'visible')
        useSeenStore.getState().look({ id, lastMessageAt });
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [id, lastMessageAt]);
}

/** Turns what was said so far into a summary. */
export const useCompact = (gatewayUrl: string, threadId: string, agentId: string) =>
  useMutation({
    mutationFn: (agent?: string) => compactThread(gatewayUrl, threadId, agent ?? agentId),
    onError: (error) => toast.error(messageOf(error)),
  });

/** How full a conversation is and what it took. Read again as the agent goes on. */
export const useContextFill = (gatewayUrl: string, threadId: string, agentId: string) =>
  useQuery({
    queryKey: keys.context(gatewayUrl, threadId, agentId),
    queryFn: () => readContext(gatewayUrl, threadId, agentId),
  });

/** The subagents a conversation asked for, the newest first. */
export const useSubagents = (gatewayUrl: string, threadId: string) =>
  useQuery({
    queryKey: keys.subagents(gatewayUrl, threadId),
    queryFn: async () => (await listSubagents(gatewayUrl, threadId)).items,
    staleTime: Number.POSITIVE_INFINITY,
  }).data;

/** A thread and what can be done in it with its agent. */
export function useThread(gatewayUrl: string, threadId: string, agentId: string) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: keys.thread(gatewayUrl, threadId),
    queryFn: () => readThread(client, gatewayUrl, threadId),
    // It is followed from here on, and read again only when the socket says so.
    staleTime: Number.POSITIVE_INFINITY,
  });
  const fail = (error: unknown) => toast.error(messageOf(error));

  const answer = useMutation({
    // In a group the answer is the addressed agent's, to the message it was addressed in.
    mutationFn: (ask?: { agent: string; seq: number }) =>
      startRun(gatewayUrl, threadId, ask?.agent ?? agentId, ask?.seq),
    onSuccess: (run) => putRun(client, gatewayUrl, run),
    onError: fail,
  });
  const stop = useMutation({
    mutationFn: (runId: string) => stopRun(gatewayUrl, threadId, runId),
    onSuccess: (run) => putRun(client, gatewayUrl, run),
    onError: fail,
  });
  const compact = useCompact(gatewayUrl, threadId, agentId);
  const older = useMutation({
    mutationFn: async () => {
      const cursor = client.getQueryData<ThreadData>(keys.thread(gatewayUrl, threadId))?.older;
      return cursor ? listMessages(gatewayUrl, threadId, cursor) : null;
    },
    onSuccess: (page) => {
      if (!page) return;
      change(client, gatewayUrl, threadId, (data) => ({
        ...data,
        messages: withMessages(page.items, data.messages),
        older: page.nextCursor,
      }));
    },
    onError: fail,
  });

  const put = (message: MessageView) =>
    change(client, gatewayUrl, threadId, (data) => ({
      ...data,
      messages: withMessages(data.messages, [message]),
    }));
  const edit = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) =>
      editMessage(gatewayUrl, threadId, id, text),
    onSuccess: (message) => {
      const data = put(message);
      // What it says now was never answered.
      if (data && !activeRun(data) && isLastSaid(data, message.id)) answer.mutate();
    },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteMessage(gatewayUrl, threadId, id),
    onSuccess: put,
    onError: fail,
  });

  const subagents = useSubagents(gatewayUrl, threadId);
  const stopOne = useMutation({
    mutationFn: (subagent: SubagentView) => stopSubagent(gatewayUrl, subagent),
    onSuccess: (subagent) => putSubagent(client, gatewayUrl, subagent),
    onError: fail,
  });

  /** Sends what was written, or sends again what did not go: with its key it is one message. */
  const send = async (
    text: string,
    clientKey: string = crypto.randomUUID(),
    files: AttachmentView[] = [],
    /** In a group, who answers. The first goes with the message, the others are asked after it. */
    to: string[] = [],
  ) => {
    if (text === '/compact' && files.length === 0 && !isAnswerKey(clientKey))
      return compact.mutate(to[0]);
    const { put, take } = useChatStore.getState();
    put(threadId, { clientKey, text, files, error: null });
    let asked: RunView | null;
    let seq: number;
    try {
      const { run, ...message } = await postMessage(
        gatewayUrl,
        threadId,
        text,
        clientKey,
        to[0] ?? agentId,
        files.map(({ id }) => id),
      );
      asked = run;
      seq = message.seq;
      change(client, gatewayUrl, threadId, (data) => ({
        ...data,
        messages: withMessages(data.messages, [message]),
      }));
      take(threadId, clientKey);
    } catch (error) {
      put(threadId, { clientKey, text, files, error: messageOf(error) });
      return;
    }
    if (asked) putRun(client, gatewayUrl, asked);
    // It is there with no run: asked for by itself, the gateway says why.
    else answer.mutate({ agent: to[0] ?? agentId, seq });
    // Each one named answers this message, not whatever was said last by the time it is asked,
    // and a failure is told once.
    const others = await Promise.allSettled(
      to
        .slice(1)
        .map((other) =>
          startRun(gatewayUrl, threadId, other, seq).then((run) => putRun(client, gatewayUrl, run)),
        ),
    );
    const failed = others.find((one) => one.status === 'rejected');
    if (failed) fail(failed.reason);
  };

  /** Has the agent work on a machine, and tells it so. Not told, it would go on where it was. */
  const chooseMachine = async (machine: MachineChoice) => {
    try {
      await setThreadMachine(gatewayUrl, threadId, agentId, machine.id);
    } catch (error) {
      fail(error);
      return;
    }
    await send(workOn(machine), answerKey());
  };

  return {
    query,
    compacting: compact.isPending,
    compact: () => compact.mutate(undefined),
    chooseMachine,
    subagents,
    stopSubagent: (subagent: SubagentView) => stopOne.mutate(subagent),
    send,
    edit: (id: string, text: string) => edit.mutateAsync({ id, text }),
    remove: (id: string) => remove.mutateAsync(id),
    answer: () => answer.mutate(),
    stop: (runId: string) => stop.mutate(runId),
    loadOlder: () => {
      if (!older.isPending) older.mutate();
    },
  };
}

/** Reads the models again: another account is the one in use. */
export const refreshModels = (client: QueryClient, url: string) =>
  client.invalidateQueries({ queryKey: keys.models(url) });

/** The models the accounts in use offer, and the one this agent answers with. */
export function useAgentModel(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const models = useQuery({
    queryKey: keys.models(gatewayUrl),
    queryFn: () => listModels(gatewayUrl),
    staleTime: 5 * 60_000,
  });
  const chosen = useQuery({
    queryKey: keys.model(gatewayUrl, agentId),
    queryFn: () => readAgentModel(gatewayUrl, agentId),
  });
  const { mutate: choose } = useMutation({
    mutationFn: (choice: AgentModelView) => saveAgentModel(gatewayUrl, agentId, choice),
    onSuccess: (saved) => client.setQueryData(keys.model(gatewayUrl, agentId), saved),
    onError: (error) => toast.error(messageOf(error)),
  });

  // An agent always has a model of its own. One that came without is given it here, and saved, so
  // what is shown is what answers.
  const first =
    chosen.data?.model === null && models.data ? preferredModel(models.data.accounts) : undefined;
  const { accountId, model } = first ?? {};
  useEffect(() => {
    if (accountId && model) choose({ accountId, model, effort: null, fast: false });
  }, [accountId, model, choose]);

  return {
    accounts: models.data?.accounts,
    failed: models.isError,
    chosen: chosen.data,
    choose,
  };
}
