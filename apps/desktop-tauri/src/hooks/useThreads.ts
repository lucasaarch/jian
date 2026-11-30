import type { AgentModelView, DeltaPayload, RunView } from '@jian/protocol';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { preferredModel } from '../lib/models';
import {
  activeRun,
  isActive,
  refreshed,
  type ThreadData,
  unanswered,
  withMessages,
  withRun,
} from '../lib/thread';
import { followThreads } from '../platform/gatewaySocket';
import {
  compactThread,
  listMessages,
  listModels,
  listRuns,
  openHome,
  postMessage,
  readAgentModel,
  saveAgentModel,
  startRun,
  stopRun,
} from '../platform/threadsApi';
import { useChatStore } from '../stores/chatStore';

const keys = {
  threads: (url: string) => ['gateway', url, 'threads'] as const,
  thread: (url: string, id: string) => ['gateway', url, 'threads', id] as const,
  home: (url: string, agentId: string) => ['gateway', url, 'agents', agentId, 'home'] as const,
  models: (url: string) => ['gateway', url, 'models'] as const,
  // Under the models': which account an agent answers through changes as they do.
  model: (url: string, agentId: string) => ['gateway', url, 'models', agentId] as const,
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';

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

const putRun = (client: QueryClient, url: string, run: RunView) =>
  change(client, url, run.threadId, (data) => ({ ...data, runs: withRun(data.runs, run) }));

function apply(client: QueryClient, url: string, delta: DeltaPayload) {
  const chat = useChatStore.getState();
  switch (delta.type) {
    case 'message.created':
    case 'message.updated': {
      change(client, url, delta.threadId, (data) => ({
        ...data,
        messages: withMessages(data.messages, [delta]),
      }));
      if (delta.author.kind === 'agent' && delta.type === 'message.created')
        chat.hush(delta.threadId);
      if (delta.clientKey) chat.take(delta.threadId, delta.clientKey);
      break;
    }
    case 'run.delta':
      if (delta.restarted) chat.hush(delta.threadId);
      else chat.speak(delta.threadId, delta.text);
      break;
    case 'run.updated': {
      const data = putRun(client, url, delta);
      if (isActive(delta)) break;
      chat.hush(delta.threadId);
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
          useChatStore.getState().hush();
          void client.invalidateQueries({ queryKey: keys.threads(gatewayUrl) });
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
    mutationFn: () => startRun(gatewayUrl, threadId, agentId),
    onSuccess: (run) => putRun(client, gatewayUrl, run),
    onError: fail,
  });
  const stop = useMutation({
    mutationFn: (runId: string) => stopRun(gatewayUrl, threadId, runId),
    onSuccess: (run) => putRun(client, gatewayUrl, run),
    onError: fail,
  });
  const compact = useMutation({
    mutationFn: () => compactThread(gatewayUrl, threadId, agentId),
    onSuccess: () => toast.success('Summarizing the conversation'),
    onError: fail,
  });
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

  /** Sends what was written, or sends again what did not go: with its key it is one message. */
  const send = async (text: string, clientKey: string = crypto.randomUUID()) => {
    if (text === '/compact') return compact.mutate();
    const { put, take } = useChatStore.getState();
    put(threadId, { clientKey, text, error: null });
    let asked: RunView | null;
    try {
      const { run, ...message } = await postMessage(gatewayUrl, threadId, text, clientKey, agentId);
      asked = run;
      change(client, gatewayUrl, threadId, (data) => ({
        ...data,
        messages: withMessages(data.messages, [message]),
      }));
      take(threadId, clientKey);
    } catch (error) {
      put(threadId, { clientKey, text, error: messageOf(error) });
      return;
    }
    if (asked) putRun(client, gatewayUrl, asked);
    // It is there with no run: asked for by itself, the gateway says why.
    else answer.mutate();
  };

  return {
    query,
    send,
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
export function useAgentModel(gatewayUrl: string, agentId: string, canManage: boolean) {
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
    canManage && chosen.data?.model === null && models.data
      ? preferredModel(models.data.accounts)
      : undefined;
  const { accountId, model } = first ?? {};
  useEffect(() => {
    if (accountId && model)
      choose({ accountId, model, effort: null, fast: false, compactAt: null });
  }, [accountId, model, choose]);

  return {
    accounts: models.data?.accounts,
    failed: models.isError,
    chosen: chosen.data,
    choose,
  };
}
