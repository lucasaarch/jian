import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent } from 'storybook/test';
import type { PendingFile } from '../../lib/files';
import { Composer } from './Composer';

const file = (there: boolean): PendingFile => ({
  key: 'file-1',
  name: 'notes.md',
  size: 2_700,
  thumb: null,
  error: null,
  sent: there
    ? { id: 'att-1', name: 'notes.md', mime: 'text/markdown', size: 2_700, kind: 'text' }
    : null,
});

const meta = {
  title: 'Components/Chat/Composer',
  component: Composer,
  args: {
    agentName: 'Mira',
    value: '',
    working: false,
    files: [],
    onChange: fn(),
    onAttach: fn(),
    onRemoveFile: fn(),
    onSend: fn(),
    onStop: fn(),
  },
  render: function Written(args) {
    const [value, setValue] = useState(args.value);
    return <Composer {...args} value={value} onChange={setValue} />;
  },
  decorators: [
    (Story) => (
      <div className="w-[40rem] max-w-full p-6 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

const field = () => screen.getByRole('textbox', { name: 'Message Mira' });

/** Enter sends, with Shift it breaks the line, and what was sent is no longer there. */
export const Sends: Story = {
  play: async ({ args }) => {
    await userEvent.type(field(), 'Hello{Shift>}{Enter}{/Shift}there{Enter}');
    await expect(args.onSend).toHaveBeenCalledWith('Hello\nthere');
    await expect(field()).toHaveValue('');
  },
};

export const Empty: Story = {
  play: async ({ args }) => {
    await userEvent.type(field(), '   {Enter}');
    await expect(args.onSend).not.toHaveBeenCalled();
    await expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  },
};

/** With nothing written it stops the agent, and with something it sends that. */
export const WhileItWorks: Story = {
  args: { working: true },
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('button', { name: 'Stop Mira' }));
    await expect(args.onStop).toHaveBeenCalledOnce();
    await userEvent.type(field(), 'And this?');
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await expect(args.onSend).toHaveBeenCalledWith('And this?');
    await expect(args.onStop).toHaveBeenCalledOnce();
  },
};

/** Nothing goes before its files are there. */
export const WaitsForAFile: Story = {
  args: { files: [file(false)] },
  play: async ({ args }) => {
    await userEvent.type(field(), 'Look{Enter}');
    await expect(args.onSend).not.toHaveBeenCalled();
    await expect(field()).toHaveValue('Look');
  },
};

export const OnlyAFile: Story = {
  args: { files: [file(true)] },
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await expect(args.onSend).toHaveBeenCalledWith('');
    await userEvent.click(screen.getByRole('button', { name: 'Remove notes.md' }));
    await expect(args.onRemoveFile).toHaveBeenCalledWith(args.files[0]);
  },
};

export const WithANotice: Story = {
  args: { files: [file(true)], notice: 'Model A does not read images.' },
  play: async () => {
    await expect(screen.getByRole('note')).toHaveTextContent('Model A does not read images.');
  },
};

export const Attaches: Story = {
  play: async ({ args }) => {
    const notes = new File(['# Notes'], 'notes.md');
    await userEvent.upload(screen.getByTestId('file-picker'), notes);
    await expect(args.onAttach).toHaveBeenCalledWith([notes]);
  },
};
