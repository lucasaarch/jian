import type { Meta, StoryObj } from '@storybook/react-vite';
import { Settings2 } from 'lucide-react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import type { DesktopBridge, DesktopUpdateState } from '../../../shared/desktop';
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
    let updateListener: ((state: DesktopUpdateState) => void) | undefined;
    openLink.mockClear();
    Object.defineProperty(window, 'jian', {
      configurable: true,
      value: {
        appVersion: async () => '2.0.0',
        appUpdateState: async () => ({ status: 'idle' }),
        checkForAppUpdates: async () => {
          updateListener?.({ status: 'downloading', version: '2.1.0', percent: 42 });
          await new Promise((resolve) => setTimeout(resolve, 300));
          updateListener?.({ status: 'ready', version: '2.1.0' });
        },
        installAppUpdate: fn<DesktopBridge['installAppUpdate']>(),
        onAppUpdateStateChange: (listener) => {
          updateListener = listener;
          return () => {
            updateListener = undefined;
          };
        },
        preferences: async () => preferences,
        setPreference: async (key, value) => {
          preferences = { ...preferences, [key]: value };
          return preferences;
        },
        openLink: async (url: string) => {
          openLink(url);
        },
      } satisfies Pick<
        DesktopBridge,
        | 'appVersion'
        | 'appUpdateState'
        | 'checkForAppUpdates'
        | 'installAppUpdate'
        | 'onAppUpdateStateChange'
        | 'openLink'
        | 'preferences'
        | 'setPreference'
      >,
    });
    return () => {
      workspace.setRestoreLastConversation(workspace.restoreLastConversation);
      if (bridge) Object.defineProperty(window, 'jian', bridge);
      else Reflect.deleteProperty(window, 'jian');
    };
  },
  play: async ({ canvas }) => {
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

    await userEvent.click(await canvas.findByRole('button', { name: 'View releases' }));
    await expect(openLink).toHaveBeenCalledWith('https://github.com/lucasaarch/jian/releases');

    await userEvent.click(canvas.getByRole('button', { name: 'Check for updates' }));
    const progress = await canvas.findByRole('progressbar', { name: 'Jian update download' });
    await expect(progress).toHaveAttribute('aria-valuenow', '42');
    await expect(canvas.getByText('42%')).toBeInTheDocument();
    await waitFor(() =>
      expect(canvas.getByText('Version 2.1.0 is ready to install.')).toBeInTheDocument(),
    );
    await expect(canvas.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Restart to update' }));
    await expect(window.jian.installAppUpdate).toHaveBeenCalledOnce();
  },
};

export const AppearanceTheme: StoryObj<typeof meta> = {
  render: () => <WithTheme appearance />,
  beforeEach: () => {
    const previousTheme = useThemeStore.getState().choice;
    useThemeStore.getState().choose('system');
    return () => useThemeStore.getState().choose(previousTheme);
  },
  play: async ({ canvas }) => {
    const dark = canvas.getByRole('button', { name: 'Dark' });
    await userEvent.click(dark);
    await expect(dark).toHaveAttribute('aria-pressed', 'true');
    await expect(localStorage.getItem('jian-theme')).toBe('dark');

    const light = canvas.getByRole('button', { name: 'Light' });
    await userEvent.click(light);
    await expect(localStorage.getItem('jian-theme')).toBe('light');

    await userEvent.click(canvas.getByRole('button', { name: 'System' }));
    await expect(localStorage.getItem('jian-theme')).toBeNull();
  },
};
