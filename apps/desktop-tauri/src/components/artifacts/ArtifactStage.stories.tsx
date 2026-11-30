import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/artifactsApi';
import { saveFile } from '../../platform/saveFile';
import { useShellStore } from '../../stores/shellStore';
import { artifact, mockArtifacts } from '../../storybook/artifacts';
import { Shell } from '../shell/Shell';
import { Inspector } from '../shell/slots';
import { ArtifactStage } from './ArtifactStage';

let gateways = 0;

const meta = {
  title: 'Components/Artifacts/Stage',
  component: ArtifactStage,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: '', id: 'art-1', onOpen: fn(), onExpand: fn(), onClose: fn() },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <Inspector>
          <ArtifactStage {...args} />
        </Inspector>
        <p className="p-6 text-sm text-muted">The conversation.</p>
      </Shell>
    </div>
  ),
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://stage-${gateways}.test`;
    useShellStore.setState({ inspectorOpen: true, inspectorWidth: null, sidebarWidth: null });
    mocked(saveFile).mockImplementation(async (name) => name);
    mockArtifacts([artifact({ version: 3 })]);
    mocked(api.exportArtifact).mockResolvedValue(new Blob(['x']));
  },
} satisfies Meta<typeof ArtifactStage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Versions: Story = {
  play: async ({ args }) => {
    await expect(await screen.findByText('Draft 3.')).toBeVisible();
    const versions = screen.getByRole('navigation', { name: 'Versions' });
    await expect(within(versions).getByRole('button', { name: 'Newer version' })).toBeDisabled();
    await userEvent.click(within(versions).getByRole('button', { name: 'Older version' }));
    await expect(await screen.findByText('Draft 2.')).toBeVisible();
    await expect(within(versions).getByRole('status')).toHaveTextContent('Version 2 of 3');
    await userEvent.click(within(versions).getByRole('button', { name: 'Newer version' }));
    await expect(await screen.findByText('Draft 3.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show its code' }));
    await expect(screen.getByRole('region', { name: 'The code of Launch plan' })).toHaveTextContent(
      '# Launch plan',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show what changed' }));
    const changes = await screen.findByRole('region', { name: 'What changed in version 3' });
    await expect(within(changes).getByText('Draft 2.')).toBeVisible();
    await expect(within(changes).getByText('Draft 3.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Open alone' }));
    await expect(args.onExpand).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Close artifact' }));
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};

const menu = async (action: string) => {
  await userEvent.click(await screen.findByRole('button', { name: /^More about/ }));
  await userEvent.click(await screen.findByRole('menuitem', { name: action }));
};

export const Changes: Story = {
  play: async ({ args }) => {
    await menu('Rename');
    const field = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.clear(field);
    await userEvent.type(field, 'The plan{Enter}');
    await expect(await screen.findByRole('button', { name: 'More about The plan' })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Download The plan' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Word document' }));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith('The plan.docx', expect.any(Blob)));
    await expect(api.exportArtifact).toHaveBeenCalledWith(args.gatewayUrl, 'art-1', 3, 'docx');
    await expect(await screen.findByText('Saved to your downloads')).toBeInTheDocument();
    await menu('Duplicate');
    await waitFor(() => expect(args.onOpen).toHaveBeenCalledWith('art-copy'));
  },
};

export const Deletes: Story = {
  play: async ({ args }) => {
    await menu('Delete');
    const ask = await screen.findByRole('dialog');
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(args.onClose).not.toHaveBeenCalled();
    await menu('Delete');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(args.onClose).toHaveBeenCalledOnce());
  },
};

export const NotThere: Story = {
  args: { id: 'art-9' },
  play: async ({ args }) => {
    await expect(await screen.findByRole('alert')).toHaveTextContent('there is no such artifact');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};
