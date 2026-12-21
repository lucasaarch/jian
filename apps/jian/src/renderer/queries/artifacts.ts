export const conversationArtifactsKey = (
  gatewayId: string,
  agentId: string,
  conversationId: string,
) => ['conversation-artifacts', gatewayId, agentId, conversationId] as const;
