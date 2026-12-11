import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import type { DesktopBridge } from '../../../shared/desktop';
import { useTheme } from '../../hooks/useTheme';
import { useThemeStore } from '../../stores/themeStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { GeneralSettings } from './GeneralSettings';

const openLink = fn<DesktopBridge['openLink']>();

const meta = {
  title: 'Components/General Settings',
  component: GeneralSettings,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof GeneralSettings>;

export default meta;

function WithTheme() {
  useTheme();
  return <GeneralSettings />;
}

export const AppearanceAndUpdates: StoryObj<typeof meta> = {
  render: () => <WithTheme />,
  beforeEach: () => {
    const bridge = Object.getOwnPropertyDescriptor(window, 'jian');
    const previousTheme = useThemeStore.getState().choice;
    const workspace = useWorkspaceStore.getState();
    workspace.setRestoreLastConversation(true);
    let preferences = {
      openAtLogin: false,
      notifyCompleted: false,
      notifyAttention: false,
      notificationsSupported: true,
    };
    useThemeStore.getState().choose('system');
    openLink.mockClear();
    Object.defineProperty(window, 'jian', {
      configurable: true,
      value: {
        appVersion: async () => '2.0.0',
        preferences: async () => preferences,
        setPreference: async (key, value) => {
          preferences = { ...preferences, [key]: value };
          return preferences;
        },
        openLink: async (url: string) => {
          openLink(url);
        },
      } satisfies Pick<DesktopBridge, 'appVersion' | 'openLink' | 'preferences' | 'setPreference'>,
    });
    return () => {
      useThemeStore.getState().choose(previousTheme);
      workspace.setRestoreLastConversation(workspace.restoreLastConversation);
      if (bridge) Object.defineProperty(window, 'jian', bridge);
      else Reflect.deleteProperty(window, 'jian');
    };
  },
  play: async ({ canvas }) => {
    const root = canvas.getByRole('heading', { name: 'General' }).ownerDocument.documentElement;
    const dark = canvas.getByRole('button', { name: 'Dark' });
    await userEvent.click(dark);
    await expect(dark).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(root).toHaveAttribute('data-theme', 'dark'));
    await expect(localStorage.getItem('jian-theme')).toBe('dark');

    await userEvent.click(canvas.getByRole('button', { name: 'System' }));
    await expect(localStorage.getItem('jian-theme')).toBeNull();

    const login = canvas.getByRole('switch', { name: 'Open at login' });
    await waitFor(() => expect(login).toBeEnabled());
    await userEvent.click(login);
    await waitFor(() => expect(login).toBeChecked());
    const restore = canvas.getByRole('switch', { name: 'Restore last conversation' });
    await expect(restore).toBeChecked();
    await userEvent.click(restore);
    await expect(restore).not.toBeChecked();

    const completed = canvas.getByRole('switch', { name: 'Completed replies' });
    const attention = canvas.getByRole('switch', { name: 'Needs attention' });
    await userEvent.click(attention);
    await waitFor(() => expect(attention).toBeChecked());
    await expect(completed).not.toBeChecked();

    await expect(await canvas.findByText('Installed version 2.0.0')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'View releases' }));
    await expect(openLink).toHaveBeenCalledWith('https://github.com/lucasaarch/jian/releases');
  },
};
