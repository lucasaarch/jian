import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, screen, userEvent } from 'storybook/test';
import type { DesktopBridge } from '../../../shared/desktop';
import { Markdown } from './Markdown';

const openInAppBrowser = fn();
const openInSystemBrowser = fn<DesktopBridge['openLink']>();
const originalBridge = window.jian;

const meta = {
  title: 'Components/Markdown',
  component: Markdown,
  args: {
    text: '[Jian documentation](https://example.com/docs)',
    onOpenLink: openInAppBrowser,
  },
} satisfies Meta<typeof Markdown>;

export default meta;

export const ChatLinkNavigation: StoryObj<typeof meta> = {
  beforeEach: () => {
    openInAppBrowser.mockClear();
    openInSystemBrowser.mockClear();
    window.jian = { ...originalBridge, openLink: openInSystemBrowser } as DesktopBridge;

    return () => {
      if (originalBridge) window.jian = originalBridge;
      else Reflect.deleteProperty(window, 'jian');
    };
  },
  play: async () => {
    const link = screen.getByRole('link', { name: 'Jian documentation' });
    await userEvent.click(link);
    await expect(openInAppBrowser).toHaveBeenCalledWith('https://example.com/docs');
    fireEvent.click(link, { metaKey: true });
    await expect(openInSystemBrowser).toHaveBeenCalledWith('https://example.com/docs');
  },
};
