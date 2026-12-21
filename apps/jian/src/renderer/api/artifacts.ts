import {
  getConversationArtifactDocument,
  getConversationArtifactVersion,
  listConversationArtifacts,
  type SetConversationArtifactVisibilityData,
  setConversationArtifactVisibility,
} from '@jian/protocol';
import { gatewayBaseUrl, gatewayRequest, readJson } from './client';

export type ArtifactVisibilityChange = SetConversationArtifactVisibilityData['body'];

export const artifactsApi = {
  previewUrl: (
    gatewayId: string,
    agentId: string,
    conversationId: string,
    artifactId: string,
    version: number,
  ) =>
    `${gatewayBaseUrl(gatewayId)}/v1/agents/${agentId}/conversations/${conversationId}/artifacts/${artifactId}/versions/${version}/preview`,
  list: (gatewayId: string, agentId: string, conversationId: string, signal: AbortSignal) =>
    readJson(
      listConversationArtifacts({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId, conversationId },
      }),
    ),
  version: (
    gatewayId: string,
    agentId: string,
    conversationId: string,
    artifactId: string,
    version: number,
    signal: AbortSignal,
  ) =>
    readJson(
      getConversationArtifactVersion({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId, conversationId, artifactId, version: String(version) },
      }),
    ),
  document: (
    gatewayId: string,
    agentId: string,
    conversationId: string,
    artifactId: string,
    version: number,
    signal: AbortSignal,
  ) =>
    readJson(
      getConversationArtifactDocument({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId, conversationId, artifactId, version: String(version) },
      }),
    ),
  visibility: (
    gatewayId: string,
    agentId: string,
    conversationId: string,
    artifactId: string,
    body: ArtifactVisibilityChange,
  ) =>
    readJson(
      setConversationArtifactVisibility({
        ...gatewayRequest(gatewayId),
        path: { agentId, conversationId, artifactId },
        body,
      }),
    ),
};
