import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, within } from 'storybook/test';
import { artifact } from '../../storybook/artifacts';
import { MoveDialog } from './MoveDialog';

const folder = (id: string, name: string) => ({
  id,
  name,
  createdBy: 'owner-synthetic',
  createdAt: '2026-01-01T00:00:00Z',
});

const meta = {
  title: 'Components/Artifacts/Move Dialog',
  component: MoveDialog,
  parameters: { layout: 'fullscreen' },
  args: {
    open: true,
    artifact: artifact({ folderId: 'folder-2' }),
    folders: [folder('folder-1', 'Work'), folder('folder-2', 'Home')],
    onMove: fn(),
    onNewFolder: fn(),
    onOpenChange: fn(),
  },
} satisfies Meta<typeof MoveDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const choice = async (name: string) =>
  within(await screen.findByRole('dialog')).getByRole('button', { name });

export const Moves: Story = {
  play: async ({ args }) => {
    // Where it is now is marked, and nothing else is.
    await expect(await choice('Home')).toHaveAttribute('aria-pressed', 'true');
    await expect(await choice('No folder')).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(await choice('Work'));
    await expect(args.onMove).toHaveBeenLastCalledWith('folder-1');
    await userEvent.click(await choice('No folder'));
    await expect(args.onMove).toHaveBeenLastCalledWith(null);
    await userEvent.click(await choice('New folder'));
    await expect(args.onNewFolder).toHaveBeenCalledOnce();
  },
};

export const InNone: Story = {
  args: { artifact: artifact() },
  play: async () => {
    await expect(await choice('No folder')).toHaveAttribute('aria-pressed', 'true');
  },
};

export const NoFoldersYet: Story = { args: { artifact: artifact(), folders: [] } };

export const ManyAndLong: Story = {
  args: {
    artifact: artifact({ title: 'A plan whose name goes on and on and on and on and on' }),
    folders: Array.from({ length: 30 }, (_, at) =>
      folder(
        `folder-${at}`,
        at === 3 ? 'A folder with a name that goes on '.repeat(3) : `Folder ${at + 1}`,
      ),
    ),
  },
  play: async () => {
    // The last is reached, however many there are.
    const last = await choice('New folder');
    last.scrollIntoView();
    await expect(last).toBeVisible();
  },
};
