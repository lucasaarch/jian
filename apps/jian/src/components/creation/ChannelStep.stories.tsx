import type { ChannelAccountView, ChannelOwnerCodeView, ChannelStateView } from '@jian/protocol';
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

const ownerCode: ChannelOwnerCodeView = {
  code: '0123456789abcdef0123456789abcdef',
  link: 'https://t.me/example_test_bot?start=0123456789abcdef0123456789abcdef',
  expiresAtMs: Date.UTC(2030, 0, 1, 12, 15),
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
    makeOwnerCode: fn(async () => ownerCode),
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

/** The bot knows who connected it once they sent the code back. */
export const TelegramLinkedToYou: Story = {
  args: {
    listChannels: fn(async () => [{ ...telegram, status: 'connected' }]),
    readChannel: fn(async () => ({
      ...connectedState,
      account: { ...connectedState.account, ownerAddress: '1000001' },
    })),
  },
};
