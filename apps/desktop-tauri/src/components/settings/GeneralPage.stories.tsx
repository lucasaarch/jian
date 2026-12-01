import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor } from 'storybook/test';
import * as desktop from '../../platform/desktop';
import { useThemeStore } from '../../stores/themeStore';
import { mockTauri, mockWeb } from '../../storybook/tauri';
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
  beforeEach: mockWeb,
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

/** What the app does without its window is said only where there is one. */
export const InTheApp: Story = {
  beforeEach: () => {
    mockTauri('macos');
    mocked(desktop.opensAtLogin).mockResolvedValue(false);
    mocked(desktop.openAtLogin).mockResolvedValue();
    mocked(desktop.quit).mockResolvedValue();
  },
  play: async () => {
    const login = await screen.findByRole('switch', { name: 'Open at login' });
    await waitFor(() => expect(login).toBeEnabled());
    await userEvent.click(login);
    await waitFor(() => expect(login).toBeChecked());
    await expect(mocked(desktop.openAtLogin).mock.lastCall?.[0]).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }));
    await expect(desktop.quit).toHaveBeenCalledOnce();
  },
};

/** The system would not: the switch is as it was, and says why. */
export const LoginRefused: Story = {
  beforeEach: () => {
    mockTauri('macos');
    mocked(desktop.opensAtLogin).mockResolvedValue(false);
    mocked(desktop.openAtLogin).mockRejectedValue(new Error('The system did not allow it.'));
  },
  play: async () => {
    const login = await screen.findByRole('switch', { name: 'Open at login' });
    await waitFor(() => expect(login).toBeEnabled());
    await userEvent.click(login);
    await expect(await screen.findByText('The system did not allow it.')).toBeInTheDocument();
    await expect(login).not.toBeChecked();
  },
};
