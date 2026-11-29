import type {
  CodexDeviceLoginStarted,
  ProviderAccountSummary,
  StartCodexDeviceLogin,
} from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, mocked } from 'storybook/test';
import { readCodexDeviceLoginStatus } from '../../platform/gatewayApi';
import { ProviderStep } from './ProviderStep';

const activeOpenAi: ProviderAccountSummary = {
  id: 'provider-synthetic-openai',
  provider: 'openai',
  mode: 'api',
  label: 'Personal OpenAI',
  baseUrl: null,
  active: true,
  hasKey: true,
  needsLogin: false,
  createdAt: '2026-01-01T00:00:00Z',
};

const activeAnthropic: ProviderAccountSummary = {
  ...activeOpenAi,
  id: 'provider-synthetic-anthropic',
  provider: 'anthropic',
  label: 'Work Claude',
  active: true,
};

const inactiveAnthropic: ProviderAccountSummary = {
  ...activeAnthropic,
  id: 'provider-synthetic-anthropic-inactive',
  active: false,
};

const meta = {
  title: 'Components/Welcome/Provider Step',
  component: ProviderStep,
  beforeEach: () => {
    mocked(readCodexDeviceLoginStatus).mockResolvedValue({
      status: 'pending',
      account: null,
      error: null,
    });
  },
  args: {
    gatewayUrl: 'http://127.0.0.1:4410',
    providers: [],
    onSaveProvider: fn(async () => activeOpenAi),
    onActivateProvider: fn(async () => ({ ...inactiveAnthropic, active: true })),
    onStartCodexDeviceLogin: fn(
      async (_request: StartCodexDeviceLogin): Promise<CodexDeviceLoginStarted> => ({
        loginId: 'synthetic-login',
        verificationUrl: 'https://auth.openai.com/codex/device',
        userCode: 'ABCD-EFGH',
      }),
    ),
    onOpenAuthorizationUrl: fn(async () => {}),
    onProviderActivated: fn(),
  },
} satisfies Meta<typeof ProviderStep>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ProviderCards: Story = {};

export const WithSavedAccounts: Story = {
  args: {
    providers: [activeOpenAi, activeAnthropic],
  },
};

export const ActivationFailed: Story = {
  args: {
    providers: [inactiveAnthropic],
    onActivateProvider: fn(async () => {
      throw new Error('The provider could not be activated.');
    }),
  },
};
