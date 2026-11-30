import type { ObjectiveView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { Objective } from './Objective';

const objective: ObjectiveView = {
  threadId: 'thread',
  agentId: 'agent',
  text: 'Keep the release notes up to date until the release is out.',
  state: 'open',
  note: null,
  idleRuns: 0,
  setBy: null,
  updatedAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/Inspector/Objective',
  component: Objective,
  decorators: [
    (Story) => (
      <div className="w-80 p-4 text-ink">
        <Story />
      </div>
    ),
  ],
  args: { objective: null, onSet: fn(async () => {}), onDrop: fn() },
} satisfies Meta<typeof Objective>;

export default meta;
type Story = StoryObj<typeof meta>;

export const None: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.queryByRole('button', { name: 'Drop' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Set' }));
    const start = canvas.getByRole('button', { name: 'Start' });
    await expect(start).toBeDisabled();
    await userEvent.type(canvas.getByRole('textbox', { name: 'Objective' }), ' Ship it ');
    await userEvent.click(start);
    await expect(args.onSet).toHaveBeenCalledWith('Ship it');
    await waitFor(() => expect(canvas.queryByRole('textbox')).toBeNull());
  },
};

export const Open: Story = {
  args: { objective },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Drop' }));
    await expect(args.onDrop).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'Change' }));
    await expect(canvas.getByRole('textbox')).toHaveValue(objective.text);
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await expect(canvas.getByText(objective.text)).toBeVisible();
  },
};

/** What was written is not lost with the request that could not be made. */
export const CannotBeSet: Story = {
  args: { onSet: fn(async () => Promise.reject(new Error('away'))) },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Set' }));
    await userEvent.type(canvas.getByRole('textbox'), 'Ship it');
    await userEvent.click(canvas.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(args.onSet).toHaveBeenCalled());
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Start' })).toBeEnabled());
    await expect(canvas.getByRole('textbox')).toHaveValue('Ship it');
  },
};

export const Blocked: Story = {
  args: { objective: { ...objective, state: 'blocked', note: 'The token has expired.' } },
};

export const Met: Story = {
  args: { objective: { ...objective, state: 'done', note: 'Sent.' } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Set' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Drop' })).toBeNull();
  },
};
