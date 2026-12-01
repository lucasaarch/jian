import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { onFirstClose } from '../platform/desktop';
import { mockTauri } from '../storybook/tauri';
import { KeepsRunning } from './KeepsRunning';

let close: () => void = () => {};
let tauri: ReturnType<typeof mockTauri>;

const on = (platform: 'macos' | 'linux') => () => {
  tauri = mockTauri(platform);
  mocked(onFirstClose).mockImplementation(async (closed) => {
    close = closed;
    return () => {};
  });
};

const meta = {
  title: 'Components/Keeps Running',
  component: KeepsRunning,
} satisfies Meta<typeof KeepsRunning>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing until the window is closed, and then it is the person who closes it. */
export const ClosesOnceItIsRead: Story = {
  beforeEach: on('macos'),
  play: async () => {
    await waitFor(() => expect(onFirstClose).toHaveBeenCalled());
    await expect(screen.queryByRole('dialog')).toBeNull();
    close();
    await expect(await screen.findByText(/press ⌘Q/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close window' }));
    await expect(tauri.close).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
};

export const OutsideMacOS: Story = {
  beforeEach: on('linux'),
  play: async () => {
    await waitFor(() => expect(onFirstClose).toHaveBeenCalled());
    close();
    await expect(await screen.findByText(/in the tray, or in Settings/)).toBeInTheDocument();
  },
};
