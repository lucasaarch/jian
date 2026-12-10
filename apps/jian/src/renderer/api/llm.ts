import {
  type CompleteAgentChatData,
  type CompleteChatData,
  completeAgentChat,
  completeChat,
  deleteConversation,
  type GetLlmUsageData,
  getConversation,
  getLlmUsage,
  type ListLlmModelsData,
  listConversations,
  listLlmModels,
  type StreamAgentChatData,
  type StreamConversationData,
} from '@jian/protocol';
import { ensureSuccess, gatewayClient, readJson } from './client';
import { readLlmStream } from './llm-stream';

export const llmApi = {
  listModels: (query: ListLlmModelsData['query'], signal?: AbortSignal) =>
    readJson(listLlmModels({ client: gatewayClient, query, signal })),
  readUsage: (query: GetLlmUsageData['query'], signal?: AbortSignal) =>
    readJson(getLlmUsage({ client: gatewayClient, query, signal })),
  listConversations: (id: string, signal?: AbortSignal) =>
    readJson(listConversations({ client: gatewayClient, path: { id }, signal })),
  readConversation: (id: string, conversationId: string, before?: string, signal?: AbortSignal) =>
    readJson(
      getConversation({
        client: gatewayClient,
        path: { id, conversationId },
        query: { before },
        signal,
      }),
    ),
  async deleteConversation(id: string, conversationId: string) {
    ensureSuccess(
      await deleteConversation({ client: gatewayClient, path: { id, conversationId } }),
    );
  },
  chat: (body: CompleteChatData['body'], signal?: AbortSignal) =>
    readJson(completeChat({ client: gatewayClient, body, signal })),
  agentChat: (id: string, body: CompleteAgentChatData['body'], signal?: AbortSignal) =>
    readJson(completeAgentChat({ client: gatewayClient, path: { id }, body, signal })),
  streamAgentChat: (id: string, body: StreamAgentChatData['body'], signal?: AbortSignal) =>
    requestStream({ url: '/v1/llm/agents/{id}/chat/stream', path: { id }, body }, signal),
  streamConversation: (id: string, body: StreamConversationData['body'], signal?: AbortSignal) =>
    requestStream({ url: '/v1/llm/agents/{id}/conversations/stream', path: { id }, body }, signal),
};

function requestStream(
  request: StreamAgentChatData | StreamConversationData,
  signal?: AbortSignal,
) {
  // A POST turn creates server state. Read the SSE body without automatic reconnection.
  return readLlmStream(() =>
    gatewayClient.post({
      ...request,
      signal,
      parseAs: 'stream',
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
    }),
  );
}
