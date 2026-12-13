import type { Meta, StoryObj } from '@storybook/react-vite';
import { Settings2 } from 'lucide-react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import type { DesktopBridge } from '../../../shared/desktop';
import { useTheme } from '../../hooks/useTheme';
import { findWallpaperOption } from '../../lib/wallpapers';
import { useShellStore } from '../../stores/shellStore';
import { useThemeStore } from '../../stores/themeStore';
import { useWallpaperStore } from '../../stores/wallpaperStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Shell } from '../shell/Shell';
import { Rail, Sidebar } from '../shell/slots';
import { WallpaperSurface } from '../ui/WallpaperSurface';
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
    <WallpaperSurface>
      <Shell contentVeil={false} contentGlass>
        <Rail>
          <Settings2 size={18} className="mt-2 text-muted" aria-hidden="true" />
        </Rail>
        <Sidebar>
          <p className="p-3">Settings</p>
        </Sidebar>
        {appearance ? <AppearanceSettings /> : <GeneralSettings />}
      </Shell>
    </WallpaperSurface>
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

export const WallpaperGallery: StoryObj<typeof meta> = {
  render: () => <WithTheme appearance />,
  beforeEach: () => {
    const { sidebarOpen, sidebarWidth } = useShellStore.getState();
    useShellStore.setState({ sidebarOpen: true, sidebarWidth: null });
    const previousTheme = useThemeStore.getState().choice;
    const previousWallpaper = useWallpaperStore.getState().selected;
    const storedWallpaper = localStorage.getItem('jian-wallpaper');
    useThemeStore.getState().choose('system');
    useWallpaperStore.setState({ selected: findWallpaperOption(null).id });
    return () => {
      useShellStore.setState({ sidebarOpen, sidebarWidth });
      useThemeStore.getState().choose(previousTheme);
      useWallpaperStore.setState({ selected: previousWallpaper });
      if (storedWallpaper === null) localStorage.removeItem('jian-wallpaper');
      else localStorage.setItem('jian-wallpaper', storedWallpaper);
    };
  },
  play: async ({ canvas, canvasElement }) => {
    const root = canvas.getByRole('heading', { name: 'Appearance' }).ownerDocument.documentElement;
    const background = canvasElement.querySelector<HTMLElement>('[data-wallpaper-image]');
    if (!background) throw new Error('Workspace wallpaper was not rendered');
    const image = () => getComputedStyle(background).backgroundImage;
    const rail = await canvas.findByRole('navigation', { name: 'Places' });
    const content = canvas.getByRole('region', { name: 'Content' });
    await expect(getComputedStyle(rail).backdropFilter).toContain('blur(');
    await expect(getComputedStyle(content).backdropFilter).toContain('blur(');
    await expect(canvas.getAllByRole('radio')).toHaveLength(9);
    await expect(canvas.getByRole('radio', { name: 'Liquid Reality' })).toBeChecked();
    const strip = canvas.getByRole('radiogroup', { name: 'Wallpaper' });
    await expect(getComputedStyle(strip).overflowX).toBe('auto');
    await expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
    const next = canvas.getByRole('button', { name: 'Next wallpapers' });
    await waitFor(() => expect(next).toBeEnabled());
    const before = strip.scrollLeft;
    await userEvent.click(next);
    await waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(before));
    await userEvent.click(canvas.getByRole('button', { name: 'Previous wallpapers' }));
    await waitFor(() => expect(strip.scrollLeft).toBeLessThan(before + 1));
    await expect(canvas.getByRole('radio', { name: 'Liquid Reality' })).toBeChecked();

    const echoChamber = canvas.getByRole('radio', { name: 'Echo Chamber' });
    await userEvent.click(canvas.getByText('Echo Chamber'));
    await expect(echoChamber).toBeChecked();
    await expect(localStorage.getItem('jian-wallpaper')).toBe('echo-chamber');

    await userEvent.click(canvas.getByRole('button', { name: 'Light' }));
    await waitFor(() => expect(image()).toContain('echo-chamber-light'));
    const dark = canvas.getByRole('button', { name: 'Dark' });
    await userEvent.click(dark);
    await expect(dark).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(root).toHaveAttribute('data-theme', 'dark'));
    await waitFor(() => expect(image()).toContain('echo-chamber-dark'));
    await expect(echoChamber).toBeChecked();

    await userEvent.click(canvas.getByText('No wallpaper'));
    await expect(canvas.getByRole('radio', { name: 'No wallpaper' })).toBeChecked();
    await expect(localStorage.getItem('jian-wallpaper')).toBe('none');
    await expect(background).not.toBeInTheDocument();
    await expect(getComputedStyle(rail).backdropFilter).toBe('none');
    await expect(getComputedStyle(content).backdropFilter).toBe('none');
    await expect(localStorage.getItem('jian-theme')).toBe('dark');

    await userEvent.click(canvas.getByRole('button', { name: 'System' }));
    await expect(localStorage.getItem('jian-theme')).toBeNull();
  },
};
