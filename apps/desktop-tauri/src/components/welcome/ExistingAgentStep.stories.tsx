import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { ExistingAgentStep } from './ExistingAgentStep';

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
const theo: AgentSummary = { ...agent, id: 'agent-synthetic-2', name: 'Theo', description: '' };

const meta = {
  title: 'Components/Welcome/Existing Agent Step',
  component: ExistingAgentStep,
  args: { agents: [agent], selectedAgentId: agent.id, onSelectAgent: fn(), onCreate: fn() },
  decorators: [
    (Story) => (
      <div className="w-[36rem] max-w-full text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ExistingAgentStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** With one there is nothing to choose. */
export const One: Story = {
  play: async ({ args }) => {
    await expect(screen.getByRole('heading', { name: 'Mira' })).toBeInTheDocument();
    await expect(screen.queryByRole('combobox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Create a new agent' }));
    await expect(args.onCreate).toHaveBeenCalledOnce();
  },
};

export const Many: Story = {
  args: { agents: [agent, theo] },
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('combobox', { name: 'Your agents' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Theo' }));
    await expect(args.onSelectAgent).toHaveBeenCalledWith(theo.id);
  },
};

/** One that is not there any more: the first is shown. */
export const Gone: Story = {
  args: { agents: [theo], selectedAgentId: 'agent-gone' },
  play: async () => {
    await expect(screen.getByRole('heading', { name: 'Theo' })).toBeInTheDocument();
    await expect(screen.getByText('Your Jian agent')).toBeInTheDocument();
  },
};
