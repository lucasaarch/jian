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
import { ensureSuccess, gatewayBaseUrl, gatewayClient, gatewayRequest, readJson } from './client';
import { readLlmStream } from './llm-stream';

export const llmApi = {
  listModels: (
    gatewayId: string,
    query: ListLlmModelsData['query'],
    signal?: AbortSignal,
    mode?: 'disk',
  ) => readJson(listLlmModels({ ...gatewayRequest(gatewayId, signal, mode), query })),
  readUsage: (
    gatewayId: string,
    query: GetLlmUsageData['query'],
    signal?: AbortSignal,
    mode?: 'disk',
  ) => readJson(getLlmUsage({ ...gatewayRequest(gatewayId, signal, mode), query })),
  listConversations: (gatewayId: string, id: string, signal?: AbortSignal, mode?: 'disk') =>
    readJson(listConversations({ ...gatewayRequest(gatewayId, signal, mode), path: { id } })),
  readConversation: (
    gatewayId: string,
    id: string,
    conversationId: string,
    before?: string,
    signal?: AbortSignal,
    mode?: 'disk',
  ) =>
    readJson(
      getConversation({
        ...gatewayRequest(gatewayId, signal, mode),
        path: { id, conversationId },
        query: { before },
      }),
    ),
  async deleteConversation(gatewayId: string, id: string, conversationId: string) {
    ensureSuccess(
      await deleteConversation({ ...gatewayRequest(gatewayId), path: { id, conversationId } }),
    );
  },
  chat: (gatewayId: string, body: CompleteChatData['body'], signal?: AbortSignal) =>
    readJson(completeChat({ ...gatewayRequest(gatewayId, signal), body })),
  agentChat: (
    gatewayId: string,
    id: string,
    body: CompleteAgentChatData['body'],
    signal?: AbortSignal,
  ) => readJson(completeAgentChat({ ...gatewayRequest(gatewayId, signal), path: { id }, body })),
  streamAgentChat: (
    gatewayId: string,
    id: string,
    body: StreamAgentChatData['body'],
    signal?: AbortSignal,
  ) =>
    requestStream(
      gatewayId,
      { url: '/v1/llm/agents/{id}/chat/stream', path: { id }, body },
      signal,
    ),
  streamConversation: (
    gatewayId: string,
    id: string,
    body: StreamConversationData['body'],
    signal?: AbortSignal,
  ) =>
    requestStream(
      gatewayId,
      { url: '/v1/llm/agents/{id}/conversations/stream', path: { id }, body },
      signal,
    ),
};

function requestStream(
  gatewayId: string,
  request: StreamAgentChatData | StreamConversationData,
  signal?: AbortSignal,
) {
  // A POST turn creates server state. Read the SSE body without automatic reconnection.
  return readLlmStream(() =>
    gatewayClient.post({
      ...request,
      baseUrl: gatewayBaseUrl(gatewayId),
      signal,
      parseAs: 'stream',
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
    }),
  );
}
