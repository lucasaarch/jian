import type { ChannelAccountView, ChannelStateView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ChannelStep } from './ChannelStep';

const whatsapp: ChannelAccountView = {
  id: 'channel-synthetic-whatsapp',
  agentId: 'agent-synthetic',
  provider: 'whatsapp',
  status: 'needs_pairing',
  providerAddress: null,
  ownerAddress: null,
};

const telegram: ChannelAccountView = {
  ...whatsapp,
  id: 'channel-synthetic-telegram',
  provider: 'telegram',
  status: 'connecting',
};

const qrState: ChannelStateView = {
  account: whatsapp,
  connection: 'pairing',
  pairing: { type: 'qr', payload: 'synthetic-qr-payload' },
};

const codeState: ChannelStateView = {
  account: whatsapp,
  connection: 'pairing',
  pairing: { type: 'code', code: 'SYNTH-1234' },
};

const connectedState: ChannelStateView = {
  account: { ...telegram, status: 'connected' },
  connection: 'connected',
  pairing: null,
};

const meta = {
  title: 'Components/Agent Creation/Channel Step',
  component: ChannelStep,
  args: {
    gatewayUrl: 'http://example.test',
    agentId: 'agent-synthetic',
    listChannels: fn(async () => []),
    createChannel: fn(async () => whatsapp),
    pairChannel: fn(async () => qrState),
    readChannel: fn(async () => connectedState),
  },
} satisfies Meta<typeof ChannelStep>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ScanWhatsAppQR: Story = {};

export const PairWhatsAppWithCode: Story = {
  args: {
    pairChannel: fn(async () => codeState),
    readChannel: fn(async () => codeState),
  },
};

export const ConnectTelegramBot: Story = {
  args: {
    createChannel: fn(async () => telegram),
  },
};
