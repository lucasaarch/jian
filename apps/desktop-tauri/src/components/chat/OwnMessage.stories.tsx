import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { OwnMessage } from './OwnMessage';

const meta = {
  title: 'Components/Chat/Own Message',
  component: OwnMessage,
  args: {
    text: 'What changed in the last release?',
    edited: false,
    canEdit: true,
    canDelete: true,
    agentName: 'Mira',
    onEdit: fn(async () => {}),
    onDelete: fn(async () => {}),
  },
  decorators: [
    (Story) => (
      <div className="grid w-[36rem] max-w-full grid-cols-1 p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof OwnMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

const choose = async (action: string) => {
  await userEvent.click(screen.getByRole('button', { name: 'More about this message' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: action }));
};
const field = () => screen.findByRole('textbox', { name: 'Edit message' });

export const Edits: Story = {
  play: async ({ args }) => {
    await choose('Edit');
    const box = await field();
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.type(box, ' And before?{Shift>}{Enter}{/Shift}Thanks.{Enter}');
    await expect(args.onEdit).toHaveBeenCalledWith(
      'What changed in the last release? And before?\nThanks.',
    );
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  },
};

/** Left as it was, or left half way, nothing is written. */
export const ChangesNothing: Story = {
  play: async ({ args }) => {
    await choose('Edit');
    await userEvent.type(await field(), '{Enter}');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    await choose('Edit');
    await userEvent.type(await field(), ' no{Escape}');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    await choose('Edit');
    await userEvent.clear(await field());
    await expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(args.onEdit).not.toHaveBeenCalled();
    await expect(screen.getByText(args.text)).toBeVisible();
  },
};

/** What could not be saved is still there to be saved again. */
export const CannotBeSaved: Story = {
  args: { onEdit: fn(() => Promise.reject(new Error('The gateway is away.'))) },
  play: async ({ args }) => {
    await choose('Edit');
    const box = await field();
    await userEvent.type(box, ' Please.{Enter}');
    await waitFor(() => expect(args.onEdit).toHaveBeenCalledOnce());
    await expect(box).toHaveValue('What changed in the last release? Please.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  },
};

export const Deletes: Story = {
  play: async ({ args }) => {
    await choose('Delete');
    const ask = await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(ask).not.toBeInTheDocument());
    await expect(args.onDelete).not.toHaveBeenCalled();
    await choose('Delete');
    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await expect(args.onDelete).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
};

export const Edited: Story = { args: { edited: true } };

/** Someone else's, or one the agent works on. */
export const NotToBeChanged: Story = {
  args: { canEdit: false, canDelete: false },
  play: async () => {
    await expect(screen.queryByRole('button')).toBeNull();
  },
};
