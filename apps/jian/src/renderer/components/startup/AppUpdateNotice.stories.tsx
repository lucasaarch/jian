import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import type { DesktopBridge } from '../../../shared/desktop';
import { Toaster } from '../ui/Toaster';
import { AppUpdateNotice } from './AppUpdateNotice';

const installAppUpdate = fn<DesktopBridge['installAppUpdate']>();

const meta = {
  title: 'Components/App Update Notice',
  component: AppUpdateNotice,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <>
        <Toaster />
        <Story />
      </>
    ),
  ],
} satisfies Meta<typeof AppUpdateNotice>;

export default meta;

export const DownloadedUpdate: StoryObj<typeof meta> = {
  args: {
    bridge: {
      appUpdateState: async () => ({ status: 'ready', version: '0.2.0-beta.1' }),
      installAppUpdate: async () => installAppUpdate(),
      onAppUpdateStateChange: () => () => {},
    } satisfies Pick<
      DesktopBridge,
      'appUpdateState' | 'installAppUpdate' | 'onAppUpdateStateChange'
    >,
  },
  beforeEach: () => installAppUpdate.mockClear(),
  play: async () => {
    const notifications = within(
      within(document.body).getByRole('region', { name: /Notifications/ }),
    );
    const restart = await notifications.findByRole('button', { name: 'Restart now' });
    await restart.click();
    await waitFor(() => expect(installAppUpdate).toHaveBeenCalledOnce());
  },
};

export const DownloadingUpdate: StoryObj<typeof meta> = {
  args: {
    bridge: {
      appUpdateState: async () => ({ status: 'downloading', version: '0.2.0-beta.1', percent: 42 }),
      installAppUpdate: async () => installAppUpdate(),
      onAppUpdateStateChange: () => () => {},
    } satisfies Pick<
      DesktopBridge,
      'appUpdateState' | 'installAppUpdate' | 'onAppUpdateStateChange'
    >,
  },
};
