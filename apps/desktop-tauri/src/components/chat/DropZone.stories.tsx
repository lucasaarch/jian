import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor } from 'storybook/test';
import { DropZone } from './DropZone';

const meta = {
  title: 'Components/Chat/Drop Zone',
  component: DropZone,
  parameters: { layout: 'fullscreen' },
  args: {
    label: 'Drop to send to Mira',
    onDrop: fn(),
    className: 'grid h-96 place-items-center bg-canvas text-ink',
    children: (
      <div data-testid="inside" className="rounded-3xl bg-glass-hover p-12 text-sm">
        What is in it
      </div>
    ),
  },
} satisfies Meta<typeof DropZone>;

export default meta;
type Story = StoryObj<typeof meta>;

const notes = new File(['# Notes'], 'notes.md');

/** What a browser carries files in cannot be made by a page in every one of them. */
const give = (target: Element, type: string, types: string[] = ['Files']) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = { types, files: types.includes('Files') ? [notes] : [], dropEffect: '' };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
  return event;
};
const inside = () => screen.getByTestId('inside');
const zone = () => inside().parentElement as HTMLElement;
const label = () => screen.queryByText('Drop to send to Mira');

export const Over: Story = {
  play: async () => {
    give(zone(), 'dragenter');
    await waitFor(() => expect(label()).toBeInTheDocument());
  },
};

/** Going over what is in it is not leaving it. */
export const OverWhatIsInside: Story = {
  play: async () => {
    give(zone(), 'dragenter');
    give(inside(), 'dragenter');
    give(zone(), 'dragleave');
    await waitFor(() => expect(label()).toBeInTheDocument());
    give(inside(), 'dragleave');
    await waitFor(() => expect(label()).toBeNull());
  },
};

/** The window is not left for the file, as it would be where nobody takes it. */
export const Dropped: Story = {
  play: async ({ args }) => {
    give(inside(), 'dragenter');
    await expect(give(inside(), 'dragover').defaultPrevented).toBe(true);
    await expect(give(inside(), 'drop').defaultPrevented).toBe(true);
    await expect(args.onDrop).toHaveBeenCalledWith([notes]);
    await waitFor(() => expect(label()).toBeNull());
  },
};

export const NotAFile: Story = {
  play: async ({ args }) => {
    for (const type of ['dragenter', 'dragover', 'drop'])
      await expect(give(inside(), type, ['text/plain']).defaultPrevented).toBe(false);
    await expect(label()).toBeNull();
    await expect(args.onDrop).not.toHaveBeenCalled();
  },
};
