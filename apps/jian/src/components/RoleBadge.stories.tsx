import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { agentRoles } from './creation/agentRoles';
import { RoleBadge } from './RoleBadge';

const meta = {
  title: 'Components/Role Badge',
  component: RoleBadge,
  args: { role: 'developer' },
} satisfies Meta<typeof RoleBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each role has a sign of its own, so one is told from another before it is read. */
export const All: Story = {
  render: () => (
    <div className="flex max-w-sm flex-wrap gap-2 p-6">
      {agentRoles.map(({ id }) => (
        <RoleBadge key={id} role={id} />
      ))}
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    for (const { name } of agentRoles) await expect(canvas.getByText(name)).toBeVisible();
    const drawn = [...canvasElement.querySelectorAll('svg')].map((svg) => svg.innerHTML);
    await expect(new Set(drawn).size).toBe(agentRoles.length);
  },
};

export const Unknown: Story = {
  args: { role: 'of-another-version' },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('svg')).toBeNull();
  },
};
