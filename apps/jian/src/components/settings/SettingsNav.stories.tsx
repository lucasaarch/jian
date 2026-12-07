import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { SettingsNav } from './SettingsNav';

const meta = {
  title: 'Components/Settings/Nav',
  component: SettingsNav,
  args: { page: 'general', onGo: fn() },
  decorators: [
    (Story) => (
      <div className="flex h-80 w-64 flex-col bg-surface text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SettingsNav>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OnGeneral: Story = {
  play: async ({ args }) => {
    const at = (name: string) => screen.getByRole('button', { name });
    await expect(at('General')).toHaveAttribute('aria-current', 'page');
    await expect(at('Providers')).not.toHaveAttribute('aria-current');
    await userEvent.click(at('Providers'));
    await expect(args.onGo).toHaveBeenCalledWith('providers');
    await expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    await userEvent.click(at('Updates'));
    await expect(args.onGo).toHaveBeenCalledWith('updates');
  },
};

export const OnProviders: Story = { args: { page: 'providers' } };

/** MCP servers are plugins now, under Customize: Settings has no page for them. */
export const NoMcpHere: Story = {
  play: async () => {
    await expect(screen.getByRole('button', { name: 'Machines' })).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'MCP' })).toBeNull();
  },
};

export const OnMachines: Story = {
  args: { page: 'machines' },
};
