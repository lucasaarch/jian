import type { Meta, StoryObj } from '@storybook/react-vite';
import { StatusMark } from './StatusMark';

const meta = {
  tags: ['!test'],
  title: 'Components/Status Mark',
  component: StatusMark,
  parameters: {
    layout: 'centered',
  },
  decorators: [
    (Story) => (
      <div className="flex min-h-32 min-w-80 items-center justify-center bg-canvas p-8 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof StatusMark>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Pending: Story = {
  args: {
    status: 'pending',
    label: 'Waiting to start',
  },
};

export const Connecting: Story = {
  args: {
    status: 'running',
    label: 'Connecting gateway',
    size: 18,
  },
};

export const DeterminateProgress: Story = {
  args: {
    status: 'running',
    progress: 0.62,
    label: 'Uploading files',
  },
};

export const Completed: Story = {
  args: {
    status: 'done',
    label: 'Gateway connected',
  },
};

export const Failed: Story = {
  args: {
    status: 'failed',
    label: 'Gateway unavailable',
  },
};

export const Cancelled: Story = {
  args: {
    status: 'cancelled',
    label: 'Connection cancelled',
  },
};

export const IconOnly: Story = {
  args: {
    status: 'done',
  },
};
