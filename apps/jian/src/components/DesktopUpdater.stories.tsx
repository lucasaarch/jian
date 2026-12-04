import type { Meta, StoryObj } from '@storybook/react-vite';
import { relaunch } from '@tauri-apps/plugin-process';
import type { Update } from '@tauri-apps/plugin-updater';
import { check } from '@tauri-apps/plugin-updater';
import { expect, fn, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { DesktopUpdater } from './DesktopUpdater';

let update: Update;
let downloadAndInstall = fn(async () => {});
let close = fn(async () => {});

function makeUpdate(install: () => Promise<void>): Update {
  downloadAndInstall = fn(install);
  close = fn(async () => {});
  return {
    version: '0.2.0',
    currentVersion: '0.1.0-rc.2',
    body: 'Bug fixes and reliability improvements.',
    downloadAndInstall,
    close,
  } as unknown as Update;
}

const meta = {
  title: 'Desktop/Updater',
  component: DesktopUpdater,
  args: { enabled: true },
  beforeEach: () => {
    mocked(check).mockReset();
    mocked(relaunch).mockReset();
    update = makeUpdate(async () => {});
    mocked(check).mockResolvedValue(update);
    mocked(relaunch).mockResolvedValue(undefined);
  },
} satisfies Meta<typeof DesktopUpdater>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Available: Story = {
  play: async () => {
    await screen.findByRole('dialog', { name: 'An update is available' });
    await userEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    await waitFor(() => expect(downloadAndInstall).toHaveBeenCalledOnce());
    await waitFor(() => expect(relaunch).toHaveBeenCalledOnce());
  },
};

export const InstallFailed: Story = {
  beforeEach: () => {
    update = makeUpdate(async () => {
      throw new Error('Signature verification failed.');
    });
    mocked(check).mockResolvedValue(update);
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
    mocked(check).mockRejectedValue(new Error('No published release is available.'));
  },
  play: async () => {
    await waitFor(() => expect(check).toHaveBeenCalledOnce());
    await expect(screen.queryByRole('dialog')).toBeNull();
  },
};
