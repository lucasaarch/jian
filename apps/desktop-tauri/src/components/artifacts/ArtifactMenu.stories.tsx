import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/artifactsApi';
import { artifact, mockArtifacts } from '../../storybook/artifacts';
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
  await userEvent.click(screen.getByRole('button', { name: 'More about Launch plan' }));
  await waitFor(() => expect(screen.getByRole('menuitem', { name: action })).toBeVisible());
  await userEvent.click(screen.getByRole('menuitem', { name: action }));
};

export const Renames: Story = {
  play: async ({ args }) => {
    await choose('Rename');
    const field = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.clear(field);
    await userEvent.type(field, 'The plan{Enter}');
    await waitFor(() =>
      expect(api.updateArtifact).toHaveBeenCalledWith(args.gatewayUrl, 'art-1', {
        title: 'The plan',
      }),
    );
  },
};

/** A copy is made, and it is the copy that is shown. */
export const Duplicates: Story = {
  play: async ({ args }) => {
    await choose('Duplicate');
    await waitFor(() => expect(args.onOpen).toHaveBeenCalledOnce());
    await expect(args.onOpen).not.toHaveBeenCalledWith('art-1');
  },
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
