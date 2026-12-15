import {
  type ReadConversationControlResponse,
  readConversationControl,
  type UpdateConversationControlData,
  updateConversationControl,
} from '@jian/protocol';
import { gatewayRequest, readJson } from './client';

export type ConversationControl = ReadConversationControlResponse;
export type ConversationControlAction = UpdateConversationControlData['body'];
export type ConversationProtection = ConversationControl['protection'];
export type ConversationObjective = NonNullable<ConversationControl['objective']>;

export const conversationControlApi = {
  read(gatewayId: string, agentId: string, conversationId: string, signal: AbortSignal) {
    return readJson(
      readConversationControl({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId, conversationId },
      }),
    );
  },
  update(
    gatewayId: string,
    agentId: string,
    conversationId: string,
    body: ConversationControlAction,
  ) {
    return readJson(
      updateConversationControl({
        ...gatewayRequest(gatewayId),
        path: { agentId, conversationId },
        body,
      }),
    );
  },
};
