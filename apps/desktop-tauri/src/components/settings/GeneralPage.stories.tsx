import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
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
  beforeEach: () => {
    mockWeb();
    mocked(desktop.notifies).mockResolvedValue(true);
    mocked(desktop.setNotifies).mockReset();
    mocked(desktop.computerAllowed).mockResolvedValue({ screen: true, input: false });
    mocked(desktop.askComputer).mockClear().mockResolvedValue();
  },
} satisfies Meta<typeof GeneralPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChoosesTheTheme: Story = {
  play: async ({ args }) => {
    const before = useThemeStore.getState().choice;
    await userEvent.click(await screen.findByRole('button', { name: 'Light' }));
    await expect(useThemeStore.getState().choice).toBe('light');
    await userEvent.click(screen.getByRole('button', { name: 'Dark' }));
    await expect(useThemeStore.getState().choice).toBe('dark');
    await expect(localStorage.getItem('jian-theme')).toBe('dark');
    // The system's is followed by keeping none.
    await userEvent.click(screen.getByRole('button', { name: 'System' }));
    await expect(localStorage.getItem('jian-theme')).toBeNull();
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
  },
  play: async () => {
    const login = await screen.findByRole('switch', { name: 'Open at login' });
    await waitFor(() => expect(login).toBeEnabled());
    await userEvent.click(login);
    await waitFor(() => expect(login).toBeChecked());
    await expect(mocked(desktop.openAtLogin).mock.lastCall?.[0]).toBe(true);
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

export const TurnsNotificationsOff: Story = {
  beforeEach: () => {
    mockTauri('macos');
    let on = true;
    mocked(desktop.opensAtLogin).mockResolvedValue(false);
    mocked(desktop.notifies).mockImplementation(async () => on);
    mocked(desktop.setNotifies).mockImplementation(async (next) => {
      on = next;
    });
  },
  play: async () => {
    const sign = await screen.findByRole('switch', { name: 'Notifications' });
    await waitFor(() => expect(sign).toBeChecked());
    await userEvent.click(sign);
    await waitFor(() => expect(sign).not.toBeChecked());
    await expect(mocked(desktop.setNotifies).mock.lastCall?.[0]).toBe(false);
  },
};

/** The system's answer is what counts, and is said as it is. */
export const NotificationsRefused: Story = {
  beforeEach: () => {
    mockTauri('macos');
    mocked(desktop.opensAtLogin).mockResolvedValue(false);
    mocked(desktop.notifies).mockResolvedValue(false);
    mocked(desktop.setNotifies).mockRejectedValue(
      "Notifications of Jian are off in the system's settings.",
    );
  },
  play: async () => {
    const sign = await screen.findByRole('switch', { name: 'Notifications' });
    await waitFor(() => expect(sign).toBeEnabled());
    await userEvent.click(sign);
    await expect(await screen.findByText(/off in the system's settings/)).toBeInTheDocument();
    await waitFor(() => expect(sign).not.toBeChecked());
  },
};

/** What agents may do on the screen is what the system allows, and what is missing is asked for. */
export const UsingThisComputer: Story = {
  beforeEach: () => {
    mockTauri('macos');
    mocked(desktop.opensAtLogin).mockResolvedValue(false);
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Using this computer' });
    await expect(within(group).getByText(/Press Esc to stop them/)).toBeVisible();
    await waitFor(() => expect(within(group).getByText('Allowed')).toBeVisible());
    await userEvent.click(within(group).getByRole('button', { name: 'Allow…' }));
    await expect(desktop.askComputer).toHaveBeenCalledWith('input');
  },
};

/** Elsewhere nothing has to be allowed, and nothing is said of it. */
export const NothingToAllow: Story = {
  beforeEach: () => {
    mockTauri('windows');
    mocked(desktop.opensAtLogin).mockResolvedValue(false);
  },
  play: async () => {
    await screen.findByRole('switch', { name: 'Open at login' });
    await expect(screen.queryByRole('region', { name: 'Using this computer' })).toBeNull();
  },
};
