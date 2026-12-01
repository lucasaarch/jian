import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { SettingsNav } from './SettingsNav';

const meta = {
  title: 'Components/Settings/Nav',
  component: SettingsNav,
  args: { page: 'general', onGo: fn(), onBack: fn() },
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
    await userEvent.click(at('Back'));
    await expect(args.onBack).toHaveBeenCalledOnce();
  },
};

export const OnProviders: Story = { args: { page: 'providers' } };

export const OnMachines: Story = {
  args: { page: 'machines' },
  play: async ({ args }) => {
    const machines = screen.getByRole('button', { name: 'Machines' });
    await expect(machines).toHaveAttribute('aria-current', 'page');
    await userEvent.click(machines);
    await expect(args.onGo).toHaveBeenCalledWith('machines');
  },
};
