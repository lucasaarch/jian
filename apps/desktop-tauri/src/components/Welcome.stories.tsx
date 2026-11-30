import type {
  AgentSummary,
  ChannelAccountView,
  ChannelStateView,
  CodexDeviceLoginStarted,
  ProviderAccountSummary,
} from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { Welcome } from './Welcome';

const activeProvider: ProviderAccountSummary = {
  id: 'provider-synthetic-1',
  provider: 'openai',
  mode: 'api',
  label: 'OpenAI',
  baseUrl: null,
  active: true,
  hasKey: true,
  needsLogin: false,
  createdAt: '2026-01-01T00:00:00Z',
};

const inactiveProvider: ProviderAccountSummary = {
  ...activeProvider,
  id: 'provider-synthetic-2',
  active: false,
};

const createdAgent: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: null,
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  role: 'developer',
  instructions: 'Help me think clearly and follow through on what matters.',
  viewers: [],
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const whatsappAccount: ChannelAccountView = {
  id: 'channel-synthetic-1',
  agentId: createdAgent.id,
  provider: 'whatsapp',
  status: 'needs_pairing',
  providerAddress: null,
  ownerAddress: null,
};

const whatsappPairing: ChannelStateView = {
  account: whatsappAccount,
  connection: 'pairing',
  pairing: { type: 'qr', payload: 'synthetic-qr-payload' },
};

const whatsappConnected: ChannelStateView = {
  account: { ...whatsappAccount, status: 'connected' },
  connection: 'connected',
  pairing: null,
};

const meta = {
  title: 'Components/Welcome',
  component: Welcome,
  args: {
    gatewayUrl: 'http://example.test',
    agents: [],
    mode: 'local',
    providers: [],
    onSaveProvider: fn(async () => activeProvider),
    onActivateProvider: fn(async () => activeProvider),
    onStartCodexDeviceLogin: fn(
      async (): Promise<CodexDeviceLoginStarted> => ({
        loginId: 'synthetic-login',
        verificationUrl: 'https://auth.openai.com/codex/device',
        userCode: 'ABCD-EFGH',
      }),
    ),
    onOpenAuthorizationUrl: fn(async () => {}),
    onCreateAgent: fn(async () => createdAgent),
    onListChannels: fn(async () => []),
    onCreateChannel: fn(async () => whatsappAccount),
    onPairChannel: fn(async () => whatsappPairing),
    onReadChannel: fn(async () => whatsappConnected),
    onComplete: fn(),
  },
} satisfies Meta<typeof Welcome>;

export default meta;

type Story = StoryObj<typeof meta>;

export const FirstRun: Story = {};

export const ServerFirstRun: Story = {
  args: {
    mode: 'server',
  },
};

export const ClaudeSetupToken: Story = {};

export const ProviderAlreadyActive: Story = {
  args: {
    providers: [activeProvider],
  },
};

export const ExistingAgentSelection: Story = {
  args: {
    agents: [createdAgent],
  },
};

export const ActivateExistingProvider: Story = {
  args: {
    providers: [inactiveProvider],
    onActivateProvider: fn(async () => ({ ...activeProvider, id: inactiveProvider.id })),
  },
};

export const ProviderActivationFailed: Story = {
  args: {
    providers: [inactiveProvider],
    onActivateProvider: fn(async () => {
      throw new Error('The provider could not be activated.');
    }),
  },
};

export const AgentCreationFailed: Story = {
  args: {
    providers: [activeProvider],
    onCreateAgent: fn(async () => {
      throw new Error('The gateway could not save this agent.');
    }),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Continue' }));
    const next = await canvas.findByRole('button', { name: 'Continue' });
    await waitFor(() => expect(next).toBeEnabled());
    await userEvent.click(next);
    await userEvent.type(await canvas.findByRole('textbox', { name: 'Agent name' }), 'Mira');
    await userEvent.click(canvas.getByRole('button', { name: 'Personal assistant' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Create agent' }));
    await expect(
      await screen.findByText('The gateway could not save this agent.'),
    ).toBeInTheDocument();
  },
};
