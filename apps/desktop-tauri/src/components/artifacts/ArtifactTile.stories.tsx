import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { artifact, FRAMES, mockArtifacts } from '../../storybook/artifacts';
import { ArtifactTile } from './ArtifactTile';

const plan = artifact();
let gateways = 0;

const meta = {
  title: 'Components/Artifacts/Tile',
  component: ArtifactTile,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: '', artifact: plan, onOpen: fn(), onOver: fn(), onDrop: fn() },
  decorators: [
    (Story) => (
      <div className="grid min-h-dvh content-start gap-6 bg-canvas p-6 text-ink">
        <div data-folder="folder-1" className="w-72 rounded-3xl bg-glass-hover p-4 text-sm">
          A folder
        </div>
        <ul className="w-72">
          <Story />
        </ul>
      </div>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `${FRAMES}/?tile-${gateways}`;
    mockArtifacts([args.artifact]);
  },
} satisfies Meta<typeof ArtifactTile>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Opens: Story = {
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('button', { name: 'Launch plan' }));
    await expect(args.onOpen).toHaveBeenCalledWith('art-1');
  },
};

export const Pinned: Story = { args: { artifact: artifact({ pinned: true }) } };

export const LongTitle: Story = {
  args: { artifact: artifact({ title: 'A plan whose name goes on and on and on and on' }) },
};

/** Its menu is its own: pressing it does not open what it is of. */
export const Menu: Story = {
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('button', { name: /^More about/ }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Move to…' })).toBeVisible());
    await expect(args.onOpen).not.toHaveBeenCalled();
  },
};
