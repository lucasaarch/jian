import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { asAddress, type PendingFile } from '../../lib/files';
import { drawing } from '../../storybook/threads';
import { PendingFiles } from './PendingFiles';

const file = (key: string, name: string, extra: Partial<PendingFile> = {}): PendingFile => ({
  key,
  name,
  size: 2_700,
  thumb: null,
  error: null,
  sent: { id: `att-${key}`, name, mime: 'text/plain', size: 2_700, kind: 'text' },
  ...extra,
});

const meta = {
  title: 'Components/Chat/Pending Files',
  component: PendingFiles,
  args: { files: [], onRemove: fn() },
  decorators: [
    (Story) => (
      <div className="w-[40rem] max-w-full rounded-3xl border border-glass-edge bg-surface p-3">
        <Story />
      </div>
    ),
  ],
  // What an image looks like is drawn, as it is when one is added.
  loaders: [async () => ({ thumb: await asAddress(await drawing(90, 56)) })],
  render: (args, { loaded }) => (
    <PendingFiles
      {...args}
      files={args.files.map((one) => (one.thumb ? { ...one, thumb: loaded.thumb } : one))}
    />
  ),
} satisfies Meta<typeof PendingFiles>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EachAsItIs: Story = {
  args: {
    files: [
      file('1', 'sunset.png', { thumb: 'drawn', size: 481_000 }),
      file('2', 'notes.md'),
      file('3', 'report.pdf', { sent: null }),
      file('4', 'photo.jpg', { thumb: 'drawn', sent: null }),
    ],
  },
  play: async ({ args }) => {
    const [image, text, going] = screen.getAllByRole('listitem');
    await expect(image).toHaveTextContent('481 KB');
    await expect(text).toHaveAttribute('aria-busy', 'false');
    await expect(going).toHaveAttribute('aria-busy', 'true');
    await expect(going).toHaveTextContent('Sending…');
    // One on its way may be called off.
    await userEvent.click(screen.getByRole('button', { name: 'Remove report.pdf' }));
    await expect(args.onRemove).toHaveBeenCalledWith(args.files[2]);
  },
};

export const AsManyAsAMessageTakes: Story = {
  args: { files: Array.from({ length: 10 }, (_, at) => file(`${at}`, `notes-${at + 1}.md`)) },
};

export const LongName: Story = {
  args: { files: [file('1', `${'a name that goes on and on '.repeat(4)}.md`)] },
};
