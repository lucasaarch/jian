import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { PageRoom } from '../../storybook/settings';
import { PluginExampleBotDialog } from './PluginExampleBotDialog';

const agents: AgentSummary[] = [
  {
    id: 'agent-research',
    name: 'Researcher',
    description: 'Finds answers and explains the evidence.',
    avatar: null,
    role: 'Researcher',
    instructions: null,
    archived: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'agent-builder',
    name: 'Builder',
    description: 'Turns plans into working software.',
    avatar: null,
    role: 'Builder',
    instructions: null,
    archived: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

const meta = {
  title: 'Components/Plugins/Example Bot Dialog',
  component: PluginExampleBotDialog,
  args: {
    open: true,
    agents,
    onOpenChange: fn(),
    onChoose: fn(),
  },
  decorators: [
    (Story) => (
      <PageRoom>
        <Story />
      </PageRoom>
    ),
  ],
} satisfies Meta<typeof PluginExampleBotDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChooseBot: Story = {};
export const NoBots: Story = { args: { agents: [] } };
