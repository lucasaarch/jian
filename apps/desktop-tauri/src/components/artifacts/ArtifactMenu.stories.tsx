import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/artifactsApi';
import { artifact, clickable, mockArtifacts } from '../../storybook/artifacts';
import { ArtifactMenu } from './ArtifactMenu';

let gateways = 0;

const meta = {
  title: 'Components/Artifacts/Menu',
  component: ArtifactMenu,
  args: { gatewayUrl: '', artifact: artifact(), onOpen: fn(), onDeleted: fn() },
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://artifact-menu-${gateways}.test`;
    mockArtifacts([args.artifact], '# Launch plan', ['Work']);
  },
} satisfies Meta<typeof ArtifactMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

const choose = async (action: string) => {
  const more = screen.getByRole('button', { name: 'More about Launch plan' });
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
};

export const Pins: Story = {
  play: async ({ args }) => {
    await choose('Pin');
    await waitFor(() =>
      expect(api.updateArtifact).toHaveBeenCalledWith(args.gatewayUrl, 'art-1', { pinned: true }),
    );
  },
};

export const Pinned: Story = {
  args: { artifact: artifact({ pinned: true }) },
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'More about Launch plan' }));
    await expect(await screen.findByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument();
  },
};

/** Into a folder that is made on the way. */
export const MovesToANewFolder: Story = {
  play: async ({ args }) => {
    await choose('Move to…');
    const ask = await screen.findByRole('dialog');
    await userEvent.click(within(ask).getByRole('button', { name: 'New folder' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Ideas{Enter}');
    await waitFor(() =>
      expect(api.updateArtifact).toHaveBeenCalledWith(args.gatewayUrl, 'art-1', {
        folderId: 'folder-2',
      }),
    );
  },
};

/** It is asked first, and what could not be deleted is not said to be gone. */
export const Deletes: Story = {
  play: async ({ args }) => {
    await choose('Delete');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(args.onDeleted).not.toHaveBeenCalled();
    mocked(api.deleteArtifact).mockRejectedValueOnce(new Error('Only who made it may.'));
    await choose('Delete');
    const confirm = within(await screen.findByRole('dialog'));
    await userEvent.click(confirm.getByRole('button', { name: 'Delete' }));
    await expect(await screen.findByText('Only who made it may.')).toBeInTheDocument();
    await expect(args.onDeleted).not.toHaveBeenCalled();
    await userEvent.click(confirm.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(args.onDeleted).toHaveBeenCalledOnce());
  },
};
