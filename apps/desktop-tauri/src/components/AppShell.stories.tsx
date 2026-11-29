import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
import { AppShell } from './AppShell';

const mira: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: null,
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  instructions: null,
  viewers: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/App Shell',
  component: AppShell,
  parameters: { layout: 'fullscreen' },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <AppShell {...args} />
    </div>
  ),
  args: {
    agents: [
      mira,
      { ...mira, id: 'agent-synthetic-2', name: 'Theo', description: 'Keeps projects moving.' },
    ],
  },
} satisfies Meta<typeof AppShell>;

export default meta;

type Story = StoryObj<typeof meta>;

export const SwitchAgent: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Theo/ }));
    await expect(canvas.getByRole('heading', { name: 'Theo' })).toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: /Theo/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
  },
};

export const Entering: Story = { args: { entering: true } };
