import {
  type AnswerBrowserRequestData,
  answerBrowserRequest,
  type CompleteAgentChatData,
  type CompleteChatData,
  cancelConversationTurn,
  claimBrowserRequest,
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
  suggestConversationTitle,
  type UpdateConversationData,
  updateConversation,
} from '@jian/protocol';
import { ensureSuccess, gatewayBaseUrl, gatewayClient, gatewayRequest, readJson } from './client';
import { readLlmStream, readResumableLlmStream } from './llm-stream';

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
    readJson(
      listConversations({
        ...gatewayRequest(gatewayId, signal, mode),
        path: { id },
        query: { includeArchived: 'true' },
      }),
    ),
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
  async updateConversation(
    gatewayId: string,
    id: string,
    conversationId: string,
    body: UpdateConversationData['body'],
  ) {
    ensureSuccess(
      await updateConversation({
        ...gatewayRequest(gatewayId),
        path: { id, conversationId },
        body,
      }),
    );
  },
  suggestConversationTitle: (gatewayId: string, id: string, conversationId: string) =>
    readJson(
      suggestConversationTitle({ ...gatewayRequest(gatewayId), path: { id, conversationId } }),
    ),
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
    readLlmStream(
      streamRequest(
        gatewayId,
        { url: '/v1/llm/agents/{id}/chat/stream', path: { id }, body },
        signal,
      ),
    ),
  async claimBrowser(
    gatewayId: string,
    path: AnswerBrowserRequestData['path'],
    requestId: string,
    signal: AbortSignal,
    replay: boolean,
  ) {
    const result = await claimBrowserRequest({
      ...gatewayRequest(gatewayId, AbortSignal.any([signal, AbortSignal.timeout(5_000)])),
      path,
      body: { requestId },
    });
    if (result.response?.status === 404 || result.response?.status === 405) return !replay;
    ensureSuccess(result);
    return result.data?.claimed ?? false;
  },
  answerBrowser: async (
    gatewayId: string,
    path: AnswerBrowserRequestData['path'],
    body: AnswerBrowserRequestData['body'],
    signal: AbortSignal,
  ) => {
    ensureSuccess(await answerBrowserRequest({ ...gatewayRequest(gatewayId, signal), path, body }));
  },
  async cancelTurn(gatewayId: string, id: string, requestId: string) {
    const result = await cancelConversationTurn({
      ...gatewayRequest(gatewayId, AbortSignal.timeout(5_000)),
      path: { id, requestId },
    });
    // Older gateways cancel execution when their stream disconnects.
    if (result.response?.status === 404 || result.response?.status === 405) return;
    ensureSuccess(result);
  },
  followTurn(gatewayId: string, id: string, runId: string, signal: AbortSignal) {
    return readResumableLlmStream(
      (requestSignal = signal, cursor) =>
        gatewayClient.get({
          url: '/v1/llm/agents/{id}/turns/{runId}/events',
          path: { id, runId },
          baseUrl: gatewayBaseUrl(gatewayId),
          signal: requestSignal,
          parseAs: 'stream',
          headers: { accept: 'text/event-stream', ...(cursor ? { 'last-event-id': cursor } : {}) },
        }),
      signal,
    );
  },
  streamConversation: (
    gatewayId: string,
    id: string,
    body: StreamConversationData['body'],
    signal?: AbortSignal,
    onReconnect?: () => void,
  ) => {
    // Gateway-managed tools are the only ones the server can resume safely.
    const resumable = !body.tools?.length;
    const replayBody = resumable
      ? { ...body, requestId: body.requestId ?? crypto.randomUUID() }
      : body;
    const request = streamRequest(
      gatewayId,
      { url: '/v1/llm/agents/{id}/conversations/stream', path: { id }, body: replayBody },
      signal,
    );
    return resumable
      ? readResumableLlmStream(request, signal, onReconnect)
      : readLlmStream(request);
  },
};

function streamRequest(
  gatewayId: string,
  request: StreamAgentChatData | StreamConversationData,
  signal?: AbortSignal,
) {
  return (requestSignal = signal, cursor?: string) =>
    gatewayClient.post({
      ...request,
      baseUrl: gatewayBaseUrl(gatewayId),
      signal: requestSignal,
      parseAs: 'stream',
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json',
        ...(cursor ? { 'last-event-id': cursor } : {}),
      },
    });
}
