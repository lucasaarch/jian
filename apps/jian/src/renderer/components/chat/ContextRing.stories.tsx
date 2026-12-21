import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor } from 'storybook/test';
import { ContextRing } from './ContextRing';

const meta = {
  title: 'Components/Context usage',
  component: ContextRing,
  args: {
    used: 2_400,
    limit: 8_000,
    breakdown: {
      conversation: 1_200,
      tools: 600,
      skills: 300,
      memories: 120,
      instructions: 100,
      other: 80,
    },
  },
  decorators: [
    (Story) => (
      <div className="flex h-40 items-end bg-canvas p-8 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ContextRing>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Breakdown: Story = {
  play: async ({ userEvent }) => {
    await userEvent.click(
      screen.getByRole('button', { name: 'Context: 30% full on the last turn' }),
    );
    await expect(screen.getByText('2,400')).toBeInTheDocument();
    await expect(screen.getByRole('progressbar', { name: 'Context window used' })).toHaveAttribute(
      'aria-valuenow',
      '30',
    );
    await expect(screen.getByText('Conversation')).toBeInTheDocument();
    await expect(screen.getByText('Tools')).toBeInTheDocument();
    await expect(screen.getByText('Skills')).toBeInTheDocument();
    await expect(screen.getByText('Memories')).toBeInTheDocument();
    await expect(screen.getByText('Instructions')).toBeInTheDocument();
    await expect(screen.getByText('Attachments & overhead')).toBeInTheDocument();
    await expect(screen.getByText('Conversation').parentElement?.parentElement).toHaveTextContent(
      '1,200 (50%)',
    );
    await expect(screen.getByText('Tools').parentElement?.parentElement).toHaveTextContent(
      '600 (25%)',
    );
    await expect(screen.getByText('Skills').parentElement?.parentElement).toHaveTextContent(
      '300 (13%)',
    );
    await expect(screen.getByText('Memories').parentElement?.parentElement).toHaveTextContent(
      '120 (5%)',
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Context usage')).not.toBeInTheDocument());
  },
};

export const NegativeUsage: Story = {
  args: { used: -25, limit: 100, breakdown: undefined },
  play: async () => {
    await expect(
      screen.getByRole('button', { name: 'Context: 0% full on the last turn' }),
    ).toBeInTheDocument();
  },
};

export const BeforeFirstRequest: Story = {
  args: { used: undefined, limit: 258_400, breakdown: undefined },
  play: async ({ userEvent }) => {
    await expect(screen.getByRole('button', { name: 'Context: 0% full' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Context: 0% full' }));
    await expect(screen.getByText('No model request yet')).toBeInTheDocument();
    await expect(screen.getByText('0')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('No model request yet')).not.toBeInTheDocument());
  },
};

export const InvalidLimit: Story = {
  args: { used: 50, limit: 0, breakdown: undefined },
  play: async () => {
    await expect(screen.queryByRole('button')).not.toBeInTheDocument();
  },
};
