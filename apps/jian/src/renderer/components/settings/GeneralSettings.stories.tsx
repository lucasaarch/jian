import type { Meta, StoryObj } from '@storybook/react-vite';
import { Settings2 } from 'lucide-react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import type { DesktopBridge } from '../../../shared/desktop';
import { useTheme } from '../../hooks/useTheme';
import { useThemeStore } from '../../stores/themeStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Shell } from '../shell/Shell';
import { Rail, Sidebar } from '../shell/slots';
import { AppearanceSettings } from './AppearanceSettings';
import { GeneralSettings } from './GeneralSettings';

const openLink = fn<DesktopBridge['openLink']>();

const meta = {
  title: 'Components/General Settings',
  component: GeneralSettings,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof GeneralSettings>;

export default meta;

function WithTheme({ appearance = false }: { appearance?: boolean }) {
  useTheme();
  return (
    <div className="relative isolate flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <Shell contentVeil={false} contentGlass>
        <Rail>
          <Settings2 size={18} className="mt-2 text-muted" aria-hidden="true" />
        </Rail>
        <Sidebar>
          <p className="p-3">Settings</p>
        </Sidebar>
        {appearance ? <AppearanceSettings /> : <GeneralSettings />}
      </Shell>
    </div>
  );
}

export const DesktopPreferencesAndUpdates: StoryObj<typeof meta> = {
  render: () => <WithTheme />,
  beforeEach: () => {
    const bridge = Object.getOwnPropertyDescriptor(window, 'jian');
    const workspace = useWorkspaceStore.getState();
    workspace.setRestoreLastConversation(true);
    let preferences = {
      openAtLogin: false,
      notifyCompleted: false,
      notifyAttention: false,
      notificationsSupported: true,
    };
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
      workspace.setRestoreLastConversation(workspace.restoreLastConversation);
      if (bridge) Object.defineProperty(window, 'jian', bridge);
      else Reflect.deleteProperty(window, 'jian');
    };
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('radiogroup', { name: 'Wallpaper' })).not.toBeInTheDocument();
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

export const AppearanceTheme: StoryObj<typeof meta> = {
  render: () => <WithTheme appearance />,
  beforeEach: () => {
    const previousTheme = useThemeStore.getState().choice;
    useThemeStore.getState().choose('system');
    return () => useThemeStore.getState().choose(previousTheme);
  },
  play: async ({ canvas, canvasElement }) => {
    const root = canvas.getByRole('heading', { name: 'Appearance' }).ownerDocument.documentElement;
    await expect(canvas.queryByRole('radiogroup', { name: 'Wallpaper' })).not.toBeInTheDocument();
    await expect(canvasElement.querySelector('[data-wallpaper-image]')).toBeNull();

    const dark = canvas.getByRole('button', { name: 'Dark' });
    await userEvent.click(dark);
    await expect(dark).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(root).toHaveAttribute('data-theme', 'dark'));
    await expect(localStorage.getItem('jian-theme')).toBe('dark');

    const light = canvas.getByRole('button', { name: 'Light' });
    await userEvent.click(light);
    await waitFor(() => expect(root).toHaveAttribute('data-theme', 'light'));

    await userEvent.click(canvas.getByRole('button', { name: 'System' }));
    await expect(localStorage.getItem('jian-theme')).toBeNull();
  },
};
