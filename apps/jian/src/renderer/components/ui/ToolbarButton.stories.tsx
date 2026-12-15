import type { Meta, StoryObj } from '@storybook/react-vite';
import { Plus } from 'lucide-react';
import { fn } from 'storybook/test';
import { ToolbarButton } from './ToolbarButton';

const meta = {
  tags: ['!test'],
  title: 'Components/Toolbar Button',
  component: ToolbarButton,
  args: {
    label: 'Create new',
    icon: Plus,
    onClick: fn(),
  },
  render: (args) => (
    <div className="bg-canvas p-4 text-ink">
      <ToolbarButton {...args} />
    </div>
  ),
} satisfies Meta<typeof ToolbarButton>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
