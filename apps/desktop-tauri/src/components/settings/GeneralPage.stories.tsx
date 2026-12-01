import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent } from 'storybook/test';
import { useThemeStore } from '../../stores/themeStore';
import { GeneralPage } from './GeneralPage';

const meta = {
  title: 'Components/Settings/General Page',
  component: GeneralPage,
  args: { gatewayUrl: 'http://127.0.0.1:4410' },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="flex h-dvh flex-col bg-canvas text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof GeneralPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChoosesTheTheme: Story = {
  play: async ({ args }) => {
    const before = useThemeStore.getState().choice;
    await userEvent.click(await screen.findByRole('button', { name: 'Light' }));
    await expect(useThemeStore.getState().choice).toBe('light');
    useThemeStore.getState().choose(before);
    await expect(screen.getByText(args.gatewayUrl)).toBeVisible();
  },
};
