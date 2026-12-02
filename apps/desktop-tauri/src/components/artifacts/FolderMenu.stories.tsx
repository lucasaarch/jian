import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/artifactsApi';
import { clickable, mockArtifacts } from '../../storybook/artifacts';
import { FolderMenu } from './FolderMenu';

let gateways = 0;

const meta = {
  title: 'Components/Artifacts/Folder Menu',
  component: FolderMenu,
  args: {
    gatewayUrl: '',
    folder: {
      id: 'folder-1',
      name: 'Work',
      createdBy: 'owner-synthetic',
      createdAt: '2026-01-01T00:00:00Z',
    },
    onDeleted: fn(),
  },
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://folder-menu-${gateways}.test`;
    mockArtifacts([], '', ['Work']);
  },
} satisfies Meta<typeof FolderMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

const choose = async (action: string) => {
  const more = screen.getByRole('button', { name: 'More about Work' });
  await clickable(more);
  await userEvent.click(more);
  // The item is read again with its ancestors: a menu that is still closing holds the page.
  const item = await waitFor(() => {
    const found = screen.getByRole('menuitem', { name: action });
    expect(found).toBeVisible();
    for (let part: Element | null = found; part; part = part.parentElement)
      expect(getComputedStyle(part).pointerEvents).not.toBe('none');
    return found;
  });
  await userEvent.click(item);
  return screen.findByRole('dialog');
};

export const Renames: Story = {
  play: async ({ args }) => {
    const field = within(await choose('Rename')).getByRole('textbox', { name: 'Name' });
    await expect(field).toHaveValue('Work');
    await userEvent.clear(field);
    await userEvent.type(field, 'Job{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(api.renameArtifactFolder).toHaveBeenCalledWith(args.gatewayUrl, 'folder-1', 'Job');
  },
};

/** It is asked first, and said that what is in it stays. */
export const Deletes: Story = {
  play: async ({ args }) => {
    const ask = await choose('Delete');
    await expect(ask).toHaveTextContent('What is in it is kept');
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(api.deleteArtifactFolder).not.toHaveBeenCalled();
    const again = await choose('Delete');
    await userEvent.click(within(again).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(args.onDeleted).toHaveBeenCalledOnce());
  },
};

/** Somebody else's folder: the gateway says why, and it is still there to be answered. */
export const MayNot: Story = {
  beforeEach: () => {
    mocked(api.deleteArtifactFolder).mockRejectedValue(new Error('Only who made it may.'));
  },
  play: async ({ args }) => {
    const ask = await choose('Delete');
    await userEvent.click(within(ask).getByRole('button', { name: 'Delete' }));
    await expect(await screen.findByText('Only who made it may.')).toBeInTheDocument();
    await expect(args.onDeleted).not.toHaveBeenCalled();
    await expect(screen.getByRole('dialog')).toBeInTheDocument();
  },
};
