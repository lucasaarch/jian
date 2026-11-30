import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, userEvent, waitFor } from 'storybook/test';
import { mockThreads } from '../storybook/threads';
import { CompactAtField } from './CompactAtField';

const agent: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: '',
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
const chosen = { accountId: 'account-1', model: 'model-a', effort: 'high', fast: true };

const meta = {
  title: 'Components/Compact At Field',
  component: CompactAtField,
  args: { gatewayUrl: 'http://compact.test', agent },
} satisfies Meta<typeof CompactAtField>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Only the size changes: the model, its effort and its speed stay. */
export const Chooses: Story = {
  beforeEach: () => {
    const { api } = mockThreads();
    mocked(api.readAgentModel).mockResolvedValue({ ...chosen, compactAt: null });
  },
  play: async ({ canvas }) => {
    const field = await canvas.findByRole('combobox', { name: 'Summarize conversations at' });
    await expect(field).toHaveDisplayValue('Automatic');
    await userEvent.selectOptions(field, '100000');
    await waitFor(() => expect(field).toHaveDisplayValue('100,000 tokens'));
  },
};

/** One set elsewhere is shown as it is. */
export const AnotherSize: Story = {
  args: { gatewayUrl: 'http://compact-other.test' },
  beforeEach: () => {
    const { api } = mockThreads();
    mocked(api.readAgentModel).mockResolvedValue({ ...chosen, compactAt: 75_000 });
  },
  play: async ({ canvas }) => {
    const field = await canvas.findByRole('combobox');
    await expect(field).toHaveDisplayValue('75,000 tokens');
  },
};
