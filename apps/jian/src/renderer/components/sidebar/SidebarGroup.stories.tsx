import type { Meta, StoryObj } from '@storybook/react-vite';
import { PanelLeft, Plus } from 'lucide-react';
import { expect, fn, screen } from 'storybook/test';
import { ToolbarButton } from '../ui/ToolbarButton';
import { SidebarGroup } from './SidebarGroup';

const meta = {
  title: 'Components/Sidebar Group',
  component: SidebarGroup,
  args: {
    title: 'Agents',
    children: null,
    action: { icon: Plus, label: 'New agent', onClick: fn() },
  },
  render: (args) => (
    <div className="w-64 border-r border-glass-edge bg-surface">
      <div className="flex justify-end p-2 pr-2.75">
        <ToolbarButton label="Hide sidebar" icon={PanelLeft} />
      </div>
      <div className="px-2">
        <SidebarGroup {...args} />
        <SidebarGroup
          title="Providers"
          action={{
            icon: Plus,
            label: 'New provider',
            tooltip: 'Providers are unavailable',
            disabled: true,
          }}
        >
          {null}
        </SidebarGroup>
      </div>
    </div>
  ),
} satisfies Meta<typeof SidebarGroup>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Actions: Story = {
  play: async ({ canvas, userEvent }) => {
    const addAgent = canvas.getByRole('button', { name: 'New agent' });
    const addProvider = canvas.getByRole('button', { name: 'New provider' });

    await userEvent.hover(addAgent);
    await screen.findByRole('tooltip', {}, { timeout: 3000 });

    await expect(addProvider).toBeDisabled();
    if (!addProvider.parentElement) throw new Error('The disabled action has no tooltip anchor.');
    await userEvent.hover(addProvider.parentElement);
    await screen.findByRole('tooltip', {}, { timeout: 3000 });
  },
};
