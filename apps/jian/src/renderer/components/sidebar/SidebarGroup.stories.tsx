import type { Meta, StoryObj } from '@storybook/react-vite';
import { PanelLeft, Plus } from 'lucide-react';
import { expect, fn, screen, waitFor } from 'storybook/test';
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
          title="Groups"
          action={{
            icon: Plus,
            label: 'New group',
            tooltip: 'Groups are unavailable',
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
    const toolbar = canvas.getByRole('button', { name: 'Hide sidebar' }).getBoundingClientRect();
    const addAgent = canvas.getByRole('button', { name: 'New agent' });
    const addGroup = canvas.getByRole('button', { name: 'New group' });
    for (const button of [addAgent, addGroup]) {
      const bounds = button.getBoundingClientRect();
      await expect([bounds.width, bounds.height, bounds.right]).toEqual([
        toolbar.width,
        toolbar.height,
        toolbar.right,
      ]);
    }

    await userEvent.hover(addAgent);
    await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent('New agent'), {
      timeout: 3_000,
    });

    await expect(addGroup).toBeDisabled();
    if (!addGroup.parentElement) throw new Error('The disabled action has no tooltip anchor.');
    await userEvent.hover(addGroup.parentElement);
    await waitFor(
      () => expect(screen.getByRole('tooltip')).toHaveTextContent('Groups are unavailable'),
      {
        timeout: 3_000,
      },
    );
  },
};
