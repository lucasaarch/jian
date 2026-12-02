import type {
  AgentModelView,
  AttachmentView,
  MessagesPage,
  MessageView,
  ModelCatalog,
  PostedMessage,
  RunsPage,
  RunView,
  SchedulesPage,
  SetAgentModelRequest,
  SubagentsPage,
  SubagentView,
  ThreadContext,
  ThreadSummary,
  ThreadsPage,
} from '@jian/protocol';
import { GatewayError, request } from './gatewayApi';

const thread = (id: string) => `/v1/threads/${encodeURIComponent(id)}`;
const agent = (id: string) => `/v1/agents/${encodeURIComponent(id)}`;
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

/**
 * The agent's home: the one conversation with it that goes on. It is their oldest direct chat,
 * which is also where the gateway puts what the agent says by itself, so the two always agree.
 * Made when there is none.
 */
export async function openHome(gatewayUrl: string, agentId: string): Promise<ThreadSummary> {
  let home: ThreadSummary | undefined;
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const page: ThreadsPage = await request(gatewayUrl, `${agent(agentId)}/threads?${query}`);
    for (const item of page.items) {
      // A subagent's is the agent talking to itself.
      if (item.kind === 'dm' && !item.parentThreadId && (!home || item.seq < home.seq)) home = item;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return (
    home ??
    request<ThreadSummary>(
      gatewayUrl,
      '/v1/threads',
      post({ kind: 'dm', title: null, members: [], agents: [agentId] }),
    )
  );
}

/** Starts a group of the owner's agents. */
export const createGroup = (
  gatewayUrl: string,
  title: string,
  agentIds: string[],
): Promise<ThreadSummary> =>
  request(gatewayUrl, '/v1/threads', post({ kind: 'group', title, members: [], agents: agentIds }));

export const renameGroup = (
  gatewayUrl: string,
  threadId: string,
  title: string,
): Promise<ThreadSummary> =>
  request(gatewayUrl, thread(threadId), { method: 'PATCH', body: JSON.stringify({ title }) });

/** Puts a group away: its messages stay where they are, and it is no longer listed. */
export const deleteGroup = (gatewayUrl: string, threadId: string): Promise<unknown> =>
  request(gatewayUrl, thread(threadId), { method: 'DELETE' });

export const addToGroup = (
  gatewayUrl: string,
  threadId: string,
  agentId: string,
): Promise<ThreadSummary> =>
  request(gatewayUrl, `${thread(threadId)}/participants`, post({ kind: 'agent', id: agentId }));

export const removeFromGroup = (
  gatewayUrl: string,
  threadId: string,
  agentId: string,
): Promise<unknown> =>
  request(gatewayUrl, `${thread(threadId)}/participants/agent/${encodeURIComponent(agentId)}`, {
    method: 'DELETE',
  });

/** The newest conversations. */
export const listThreads = (gatewayUrl: string): Promise<ThreadsPage> =>
  request(gatewayUrl, '/v1/threads?limit=100');

export const readThreadSummary = (gatewayUrl: string, threadId: string): Promise<ThreadSummary> =>
  request(gatewayUrl, thread(threadId));

/** The newest run of each agent in each conversation, where it still goes on or failed. */
export const listCurrentRuns = (gatewayUrl: string): Promise<RunsPage> =>
  request(gatewayUrl, '/v1/runs');

/** A page of messages, oldest first: the newest, or the ones before a cursor. */
export function listMessages(
  gatewayUrl: string,
  threadId: string,
  before: string | null,
): Promise<MessagesPage> {
  const query = new URLSearchParams({ limit: '50' });
  if (before) query.set('before', before);
  return request(gatewayUrl, `${thread(threadId)}/messages?${query}`);
}

/** Sends it and asks the agent to answer. Twice with one `clientKey` is one message and one run. */
export const postMessage = (
  gatewayUrl: string,
  threadId: string,
  text: string,
  clientKey: string,
  runAgent: string,
  attachments: string[] = [],
): Promise<PostedMessage> =>
  request(
    gatewayUrl,
    `${thread(threadId)}/messages`,
    post({
      parts: text ? [{ type: 'text', text }] : [],
      attachments,
      replyTo: null,
      clientKey,
      runAgent,
    }),
  );

const attachment = (threadId: string, id: string) =>
  `${thread(threadId)}/attachments/${encodeURIComponent(id)}`;

/** Sends a file, for a message that is sent after it. */
export const sendFile = (
  gatewayUrl: string,
  threadId: string,
  file: File,
  signal?: AbortSignal,
): Promise<AttachmentView> =>
  request(
    gatewayUrl,
    `${thread(threadId)}/attachments?${new URLSearchParams({ name: file.name })}`,
    {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      signal,
    },
  );

/** Takes back a file that is in no message yet. */
export const dropFile = (gatewayUrl: string, threadId: string, id: string): Promise<unknown> =>
  request(gatewayUrl, attachment(threadId, id), { method: 'DELETE' });

/** What is in a file. */
export async function readFile(gatewayUrl: string, threadId: string, id: string): Promise<Blob> {
  const response = await fetch(
    new URL(attachment(threadId, id), gatewayUrl.endsWith('/') ? gatewayUrl : `${gatewayUrl}/`),
    { cache: 'no-store' },
  );
  if (!response.ok) throw new GatewayError('The file could not be read.', response.status);
  return response.blob();
}

const message = (threadId: string, id: string) =>
  `${thread(threadId)}/messages/${encodeURIComponent(id)}`;

/** Writes it again. Only who wrote it may. */
export const editMessage = (
  gatewayUrl: string,
  threadId: string,
  id: string,
  text: string,
): Promise<MessageView> =>
  request(gatewayUrl, message(threadId, id), {
    method: 'PATCH',
    body: JSON.stringify({ parts: [{ type: 'text', text }] }),
  });

/** Takes it back: what it said is gone, and it comes back as deleted. */
export const deleteMessage = (
  gatewayUrl: string,
  threadId: string,
  id: string,
): Promise<MessageView> => request(gatewayUrl, message(threadId, id), { method: 'DELETE' });

/** The newest runs first. */
export const listRuns = (gatewayUrl: string, threadId: string): Promise<RunsPage> =>
  request(gatewayUrl, `${thread(threadId)}/runs`);

/**
 * Asks the agent to answer, the newest message or the one with `answersSeq`. While it already
 * works, that is the run this answers with.
 */
export const startRun = (
  gatewayUrl: string,
  threadId: string,
  agentId: string,
  answersSeq?: number,
): Promise<RunView> =>
  request(gatewayUrl, `${thread(threadId)}/runs`, post({ agentId, answersSeq }));

/** Where the agent works in a conversation, from its next turn on. */
export const setThreadMachine = (
  gatewayUrl: string,
  threadId: string,
  agentId: string,
  machine: string,
): Promise<unknown> =>
  request(gatewayUrl, `${thread(threadId)}/agents/${encodeURIComponent(agentId)}/machine`, {
    method: 'PUT',
    body: JSON.stringify({ machine }),
  });

/** The subagents a conversation asked for, newest first. */
export const listSubagents = (gatewayUrl: string, threadId: string): Promise<SubagentsPage> =>
  request(gatewayUrl, `${thread(threadId)}/subagents`);

export const stopSubagent = (
  gatewayUrl: string,
  { parentThreadId, threadId }: SubagentView,
): Promise<SubagentView> =>
  request(
    gatewayUrl,
    `${thread(parentThreadId)}/subagents/${encodeURIComponent(threadId)}/stop`,
    post({}),
  );

export const stopRun = (gatewayUrl: string, threadId: string, runId: string): Promise<RunView> =>
  request(gatewayUrl, `${thread(threadId)}/runs/${encodeURIComponent(runId)}/stop`, post({}));

/** Summarizes the conversation so far, with the agent's own model. */
export const compactThread = (
  gatewayUrl: string,
  threadId: string,
  agentId: string,
): Promise<unknown> => request(gatewayUrl, `${thread(threadId)}/compact`, post({ agentId }));

/** How full the conversation is, and what the agent's calls in it took. */
export const readContext = (
  gatewayUrl: string,
  threadId: string,
  agentId: string,
): Promise<ThreadContext> =>
  request(gatewayUrl, `${thread(threadId)}/context?${new URLSearchParams({ agent: agentId })}`);

export const listSchedules = (gatewayUrl: string, agentId: string): Promise<SchedulesPage> =>
  request(gatewayUrl, `${agent(agentId)}/schedules?limit=100`);

export const listModels = (gatewayUrl: string): Promise<ModelCatalog> =>
  request(gatewayUrl, '/v1/providers/models');

export const readAgentModel = (gatewayUrl: string, agentId: string): Promise<AgentModelView> =>
  request(gatewayUrl, `${agent(agentId)}/model`);

export const saveAgentModel = (
  gatewayUrl: string,
  agentId: string,
  model: SetAgentModelRequest,
): Promise<AgentModelView> =>
  request(gatewayUrl, `${agent(agentId)}/model`, { method: 'PUT', body: JSON.stringify(model) });
