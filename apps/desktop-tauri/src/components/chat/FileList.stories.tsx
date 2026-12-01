import type { AttachmentView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { saveFile } from '../../platform/saveFile';
import * as api from '../../platform/threadsApi';
import { drawing, mockThreads } from '../../storybook/threads';
import { FileList } from './FileList';

const file = (id: string, name: string, kind: string, size: number): AttachmentView => ({
  id,
  name,
  kind,
  size,
  mime: 'application/octet-stream',
});
const image = file('att-1', 'sunset.png', 'image', 481_000);
const text = file('att-2', 'notes.md', 'text', 2_700);
const other = file('att-3', 'site.zip', 'other', 4_200_000);

// What was read of a file is kept: each story has a gateway of its own.
let gateways = 0;

const meta = {
  title: 'Components/Chat/File List',
  component: FileList,
  args: { gatewayUrl: '', threadId: 'thread-synthetic', files: [image, text, other] },
  decorators: [
    (Story) => (
      <div className="grid w-[40rem] max-w-full grid-cols-1 p-6">
        <Story />
      </div>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://file-list-${gateways}.test`;
    mockThreads();
    mocked(saveFile).mockImplementation(async (name) => name);
  },
} satisfies Meta<typeof FileList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OneOfEach: Story = {
  play: async ({ args }) => {
    await expect(await screen.findByRole('img', { name: 'sunset.png' })).toBeInTheDocument();
    // Only what is seen is read before it is asked for.
    await expect(api.readFile).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Download site.zip' }));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith('site.zip', expect.any(Blob)));
    await expect(api.readFile).toHaveBeenLastCalledWith(args.gatewayUrl, args.threadId, 'att-3');
  },
};

export const OneImage: Story = { args: { files: [image] } };

export const TallImage: Story = {
  args: { files: [image] },
  beforeEach: () => {
    mocked(api.readFile).mockImplementation(() => drawing(400, 1400));
  },
};

export const ManyImages: Story = {
  args: {
    files: Array.from({ length: 5 }, (_, at) => file(`att-${at}`, `${at}.png`, 'image', 90_000)),
  },
};

export const LongName: Story = {
  args: {
    files: [
      file(
        'att-4',
        `${'the minutes of a meeting that went on and on '.repeat(3)}.pdf`,
        'other',
        90,
      ),
    ],
  },
};

/** Its bytes are gone: what it was called is still said, and that it cannot be had. */
export const CannotBeRead: Story = {
  args: { files: [image, text] },
  beforeEach: () => {
    mocked(api.readFile).mockRejectedValue(new Error('The file could not be read.'));
  },
  play: async () => {
    await expect(await screen.findByText('sunset.png')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Download notes.md' }));
    await expect(await screen.findByText('The file could not be read.')).toBeInTheDocument();
    await expect(saveFile).not.toHaveBeenCalled();
  },
};

export const None: Story = {
  args: { files: [] },
  play: async () => {
    await expect(screen.queryByRole('list', { name: 'Files' })).toBeNull();
  },
};
