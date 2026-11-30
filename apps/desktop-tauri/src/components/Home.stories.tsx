import type { AgentSummary, ProviderAccountSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test';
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

const nova: AgentSummary = { ...mira, id: 'agent-synthetic-2', name: 'Nova' };

/** Another agent is made and arrives just as the first one did, and opens in its own home. */
export const CreatesAnotherAgent: Story = {
  args: { agents: [mira], welcomeCompleted: true, onCreateAgent: fn(async () => nova) },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'New agent' }));
    // With an account in use there is nothing to connect: it starts with who it is.
    await userEvent.type(await screen.findByRole('textbox', { name: 'Agent name' }), 'Nova');
    await userEvent.click(screen.getByRole('button', { name: 'Developer' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create agent' }));
    await expect(await screen.findByText('This is the beginning.')).toBeInTheDocument();
    await expect(args.onCreateAgent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Nova', role: 'developer', visibility: 'private' }),
    );
    // Its own home first: the shell it was made from takes a moment to be gone.
    await screen.findByRole('textbox', { name: 'Message Nova' }, { timeout: 7_000 });
    await waitFor(() => {
      const agents = screen.getByRole('navigation', { name: 'Agents' });
      return expect(within(agents).getByRole('button', { name: 'Nova' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });
    // It is not the first time here.
    await expect(args.onWelcomeCompleted).not.toHaveBeenCalled();
  },
};

/** Given up, it leads back to where the person was, and no agent was made. */
export const CancelsAnotherAgent: Story = {
  args: { agents: [mira, nova], welcomeCompleted: true },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Nova' }));
    await userEvent.click(screen.getByRole('button', { name: 'New agent' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    const back = () => screen.findByRole('textbox', { name: 'Message Nova' });
    await expect(await back()).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'New agent' }));
    await screen.findByRole('textbox', { name: 'Agent name' });
    await userEvent.keyboard('{Escape}');
    await expect(await back()).toBeInTheDocument();
    await expect(args.onCreateAgent).not.toHaveBeenCalled();
  },
};

/** With no account in use there is one to connect first, as in the welcome. */
export const NeedsAProvider: Story = {
  args: { agents: [mira], welcomeCompleted: true, providers: [] },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'New agent' }));
    await expect(await screen.findByText('Bring your own model')).toBeInTheDocument();
    await expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  },
};
