import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor } from 'storybook/test';
import { Arrival } from './Arrival';

const agent: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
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

const meta = {
  title: 'Components/Arrival',
  component: Arrival,
  args: { agent, existing: false, onDone: fn() },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="h-dvh bg-canvas text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Arrival>;

export default meta;
type Story = StoryObj<typeof meta>;

/** It holds the stage a while, and then it is over, once. */
export const New: Story = {
  play: async ({ args }) => {
    await expect(await screen.findByRole('status')).toHaveTextContent('This is the beginning.');
    await expect(args.onDone).not.toHaveBeenCalled();
    await waitFor(() => expect(args.onDone).toHaveBeenCalledOnce(), { timeout: 8000 });
  },
};

export const Back: Story = {
  args: { existing: true },
  play: async () => {
    await expect(await screen.findByRole('status')).toHaveTextContent('Welcome back.');
  },
};
