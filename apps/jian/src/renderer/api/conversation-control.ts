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

function readControl(control: ConversationControl): ConversationControl {
  if (
    (control?.protection !== 'auto' && control?.protection !== 'full') ||
    !Array.isArray(control.requests) ||
    !Array.isArray(control.workers) ||
    !Array.isArray(control.steering)
  ) {
    throw new Error('The gateway returned invalid conversation controls.');
  }
  return control;
}

export const conversationControlApi = {
  read(gatewayId: string, agentId: string, conversationId: string, signal: AbortSignal) {
    return readJson(
      readConversationControl({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId, conversationId },
      }),
    ).then(readControl);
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
    ).then(readControl);
  },
};
