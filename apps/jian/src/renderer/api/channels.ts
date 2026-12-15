import {
  type AnswerChannelBrowserData,
  answerChannelBrowser,
  type ConnectChannelData,
  claimChannelBrowser,
  connectChannel,
  disconnectChannel,
  getChannelConnection,
  getContactAvatar,
  type ListChannelsResponse,
  type ListContactsResponse,
  listChannels,
  listContacts,
  restartChannelConnection,
  stopChannelConnection,
  type UpdateChannelData,
  type UpdateContactData,
  updateChannel,
  updateContact,
} from '@jian/protocol';
import { ensureSuccess, gatewayRequest, readJson } from './client';

export type Channel = ListChannelsResponse[number];
export type Contact = ListContactsResponse[number];
export type ChannelChanges = UpdateChannelData['body'];
export type ContactChanges = UpdateContactData['body'];

export const channelsApi = {
  claimBrowser: (gatewayId: string, agentId: string, conversationId: string, signal: AbortSignal) =>
    readJson(
      claimChannelBrowser({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId, conversationId },
      }),
    ),
  answerBrowser: async (
    gatewayId: string,
    agentId: string,
    conversationId: string,
    body: AnswerChannelBrowserData['body'],
    signal: AbortSignal,
  ) => {
    ensureSuccess(
      await answerChannelBrowser({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId, conversationId },
        body,
      }),
    );
  },
  list: (gatewayId: string, agentId: string, signal: AbortSignal) =>
    readJson(listChannels({ ...gatewayRequest(gatewayId, signal), path: { agentId } })),
  connect: (gatewayId: string, agentId: string, body: ConnectChannelData['body']) =>
    readJson(connectChannel({ ...gatewayRequest(gatewayId), path: { agentId }, body })),
  update: (gatewayId: string, agentId: string, channelId: string, body: ChannelChanges) =>
    readJson(updateChannel({ ...gatewayRequest(gatewayId), path: { agentId, channelId }, body })),
  async disconnect(gatewayId: string, agentId: string, channelId: string) {
    ensureSuccess(
      await disconnectChannel({ ...gatewayRequest(gatewayId), path: { agentId, channelId } }),
    );
  },
  connection: (gatewayId: string, agentId: string, channelId: string, signal: AbortSignal) =>
    readJson(
      getChannelConnection({ ...gatewayRequest(gatewayId, signal), path: { agentId, channelId } }),
    ),
  restart: (gatewayId: string, agentId: string, channelId: string) =>
    readJson(
      restartChannelConnection({ ...gatewayRequest(gatewayId), path: { agentId, channelId } }),
    ),
  stop: (gatewayId: string, agentId: string, channelId: string) =>
    readJson(stopChannelConnection({ ...gatewayRequest(gatewayId), path: { agentId, channelId } })),
  contacts: (gatewayId: string, agentId: string, signal: AbortSignal) =>
    readJson(listContacts({ ...gatewayRequest(gatewayId, signal), path: { agentId } })),
  contactAvatar: (gatewayId: string, agentId: string, contactId: string, signal: AbortSignal) =>
    readJson(
      getContactAvatar({ ...gatewayRequest(gatewayId, signal), path: { agentId, contactId } }),
    ),
  updateContact: (gatewayId: string, agentId: string, contactId: string, body: ContactChanges) =>
    readJson(updateContact({ ...gatewayRequest(gatewayId), path: { agentId, contactId }, body })),
};
