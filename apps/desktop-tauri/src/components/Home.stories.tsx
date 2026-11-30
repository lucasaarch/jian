import type { AgentSummary, ProviderAccountSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { mockThreads } from '../storybook/threads';
import { Home, type HomeProps } from './Home';

const provider: ProviderAccountSummary = {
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

const mira: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: null,
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  role: 'developer',
  instructions: null,
  viewers: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

/** Creating an agent refreshes the list, as the gateway's setup query does. */
function LiveHome(args: HomeProps) {
  const [agents, setAgents] = useState(args.agents);
  return (
    <div className="relative h-dvh overflow-hidden bg-canvas text-ink">
      <Home
        {...args}
        agents={agents}
        onCreateAgent={async (request) => {
          const created = await args.onCreateAgent(request);
          setAgents((current) => [...current, created]);
          return created;
        }}
      />
    </div>
  );
}

const meta = {
  title: 'Components/Home',
  component: Home,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => void mockThreads(),
  render: (args) => <LiveHome {...args} />,
  args: {
    gatewayUrl: 'http://example.test',
    agents: [],
    mode: 'local',
    providers: [provider],
    welcomeCompleted: false,
    onWelcomeCompleted: fn(),
    onSaveProvider: fn(async () => provider),
    onActivateProvider: fn(async () => provider),
    onStartCodexDeviceLogin: fn(),
    onOpenAuthorizationUrl: fn(async () => {}),
    onCreateAgent: fn(async () => mira),
    onListChannels: fn(async () => []),
    onCreateChannel: fn(),
    onPairChannel: fn(),
    onReadChannel: fn(),
  },
} satisfies Meta<typeof Home>;

export default meta;

type Story = StoryObj<typeof meta>;

const pressContinue = async () => {
  const button = await screen.findByRole('button', { name: 'Continue' });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
};

export const CreateFirstAgent: Story = {
  play: async ({ args }) => {
    await pressContinue();
    await pressContinue();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Agent name' }), 'Mira');
    await userEvent.click(screen.getByRole('button', { name: 'Personal assistant' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create agent' }));
    await expect(await screen.findByText('This is the beginning.')).toBeInTheDocument();
    await waitFor(
      () => expect(screen.getByRole('navigation', { name: 'Agents' })).toBeInTheDocument(),
      { timeout: 6_000 },
    );
    await expect(args.onCreateAgent).toHaveBeenCalledTimes(1);
    // The role is chosen by name; what it is told is the gateway's, and nothing is added over it.
    await expect(args.onCreateAgent).toHaveBeenCalledWith(
      expect.objectContaining({ role: expect.any(String), instructions: null }),
    );
    await expect(args.onWelcomeCompleted).toHaveBeenCalledTimes(1);
  },
};

export const OpenExistingAgent: Story = {
  args: { agents: [mira] },
  play: async ({ args }) => {
    await pressContinue();
    await userEvent.click(await screen.findByRole('button', { name: 'Open agent' }));
    await expect(await screen.findByText('Welcome back.')).toBeInTheDocument();
    await expect(args.onCreateAgent).not.toHaveBeenCalled();
  },
};

export const Returning: Story = {
  args: { agents: [mira], welcomeCompleted: true },
};
