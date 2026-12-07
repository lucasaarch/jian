import type { Meta, StoryObj } from '@storybook/react-vite';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { relaunch } from '@tauri-apps/plugin-process';
import { expect, fn, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { useUpdateStore } from '../stores/updateStore';
import { DesktopUpdater } from './DesktopUpdater';

const version = { rid: 1, currentVersion: '0.1.0-rc.2', version: '0.2.0', rawJson: {} };
const check = fn(() => version);
const install = fn(async () => {});
const close = fn(() => {});

const meta = {
  title: 'Desktop/Updater',
  component: DesktopUpdater,
  args: { enabled: true },
  beforeEach: () => {
    useUpdateStore.setState({ previews: false, status: 'idle', request: 0 });
    check.mockReset();
    install.mockReset();
    close.mockReset();
    mocked(relaunch).mockReset().mockResolvedValue(undefined);
    mockIPC((command) => {
      switch (command) {
        case 'plugin:updater|check':
          return check();
        case 'desktop_preview_update':
          return { ...version, version: '0.2.0-rc.1' };
        case 'plugin:updater|download_and_install':
          return install();
        case 'plugin:resources|close':
          return close();
      }
    });
    return clearMocks;
  },
} satisfies Meta<typeof DesktopUpdater>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Available: Story = {
  play: async () => {
    await screen.findByRole('dialog', { name: 'An update is available' });
    await userEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    await waitFor(() => expect(install).toHaveBeenCalledOnce());
    await waitFor(() => expect(relaunch).toHaveBeenCalledOnce());
  },
};

export const InstallFailed: Story = {
  beforeEach: () => {
    install.mockRejectedValue(new Error('Signature verification failed.'));
  },
  play: async () => {
    await screen.findByRole('dialog', { name: 'An update is available' });
    await userEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    await expect(await screen.findByRole('alert')).toHaveTextContent(
      'Signature verification failed.',
    );
    await expect(relaunch).not.toHaveBeenCalled();
  },
};

export const Dismissed: Story = {
  play: async () => {
    await screen.findByRole('dialog', { name: 'An update is available' });
    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(close).toHaveBeenCalledOnce();
  },
};

export const NoReleasePublished: Story = {
  beforeEach: () => {
    check.mockImplementation(() => {
      throw new Error('No published release is available.');
    });
  },
  play: async () => {
    await waitFor(() => expect(check).toHaveBeenCalledOnce());
    await expect(screen.queryByRole('dialog')).toBeNull();
  },
};

export const PreviewChannel: Story = {
  beforeEach: () => {
    useUpdateStore.setState({ previews: true });
    return () => useUpdateStore.setState({ previews: false });
  },
  play: async () => {
    await screen.findByRole('heading', { name: 'Jian 0.2.0-rc.1 is available' });
    await expect(check).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
};
