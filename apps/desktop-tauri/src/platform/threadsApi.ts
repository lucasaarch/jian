import type {
  AgentModelView,
  MessagesPage,
  ModelCatalog,
  PostedMessage,
  RunsPage,
  RunView,
  SetAgentModelRequest,
  SubagentsPage,
  SubagentView,
  ThreadSummary,
  ThreadsPage,
} from '@jian/protocol';
import { request } from './gatewayApi';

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
): Promise<PostedMessage> =>
  request(
    gatewayUrl,
    `${thread(threadId)}/messages`,
    post({ parts: [{ type: 'text', text }], replyTo: null, clientKey, runAgent }),
  );

/** The newest runs first. */
export const listRuns = (gatewayUrl: string, threadId: string): Promise<RunsPage> =>
  request(gatewayUrl, `${thread(threadId)}/runs`);

/** Asks the agent to answer. While it already works, that is the run this answers with. */
export const startRun = (gatewayUrl: string, threadId: string, agentId: string): Promise<RunView> =>
  request(gatewayUrl, `${thread(threadId)}/runs`, post({ agentId }));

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
