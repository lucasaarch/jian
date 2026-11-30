import type {
  CodexDeviceLoginStarted,
  ProviderAccountSummary,
  StartCodexDeviceLogin,
} from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent } from 'storybook/test';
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
  title: 'Components/Agent Creation/Provider Step',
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

export const ProviderRows: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect Custom server' }));
    await expect(await screen.findByRole('dialog')).toHaveAccessibleName('Connect Custom server');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  },
};

export const WithSavedAccounts: Story = {
  args: {
    providers: [activeOpenAi, activeAnthropic],
  },
};

export const WithInactiveAccounts: Story = {
  args: {
    providers: [
      activeAnthropic,
      { ...inactiveAnthropic, label: 'Personal Claude' },
      { ...inactiveAnthropic, id: 'provider-synthetic-anthropic-team', label: 'Team Claude' },
    ],
  },
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Use this account, Team Claude' }));
    await expect(args.onActivateProvider).toHaveBeenCalledWith('provider-synthetic-anthropic-team');
  },
};

export const ActivationFailed: Story = {
  args: {
    providers: [inactiveAnthropic],
    onActivateProvider: fn(async () => {
      throw new Error('The provider could not be activated.');
    }),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Use this/ }));
    await expect(
      await screen.findByText('The provider could not be activated.'),
    ).toBeInTheDocument();
  },
};
