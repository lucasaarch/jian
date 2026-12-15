import {
  type CreateGroupData,
  createGroup,
  deleteGroup,
  type GetGroupResponse,
  getGroup,
  listGroups,
  type SendGroupMessageData,
  sendGroupMessage,
  type UpdateGroupData,
  updateGroup,
} from '@jian/protocol';
import { ensureSuccess, gatewayBaseUrl, gatewayClient, gatewayRequest, readJson } from './client';

export type Group = GetGroupResponse['group'];
export type GroupMessage = GetGroupResponse['messages'][number];

export const groupsApi = {
  list: (gatewayId: string, signal: AbortSignal) =>
    readJson(listGroups(gatewayRequest(gatewayId, signal))),
  read: (gatewayId: string, groupId: string, signal: AbortSignal) =>
    readJson(getGroup({ ...gatewayRequest(gatewayId, signal), path: { groupId } })),
  create: (gatewayId: string, body: CreateGroupData['body']) =>
    readJson(createGroup({ ...gatewayRequest(gatewayId), body })),
  update: (gatewayId: string, groupId: string, body: UpdateGroupData['body']) =>
    readJson(updateGroup({ ...gatewayRequest(gatewayId), path: { groupId }, body })),
  async remove(gatewayId: string, groupId: string) {
    ensureSuccess(await deleteGroup({ ...gatewayRequest(gatewayId), path: { groupId } }));
  },
  send: (gatewayId: string, groupId: string, body: SendGroupMessageData['body']) =>
    // The gateway keeps the request open while the participating agents respond.
    readJson(
      sendGroupMessage({
        client: gatewayClient,
        baseUrl: gatewayBaseUrl(gatewayId),
        path: { groupId },
        body,
      }),
    ),
};
