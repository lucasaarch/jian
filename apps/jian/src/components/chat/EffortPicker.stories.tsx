import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { keepingPace } from '../../lib/efforts';
import { account } from '../../storybook/threads';
import { EffortPicker } from './EffortPicker';

const [base] = account('Claude Opus Next').models;
const model = base && { ...base, reasoningEfforts: ['low', 'medium', 'high', 'max'], fast: true };
const chosen = {
  accountId: 'account-1',
  model: 'claude-opus-next',
  effort: null,
  fast: false,
};

const meta = {
  title: 'Components/Chat/Effort Picker',
  component: EffortPicker,
  args: { model, chosen, onChange: fn() },
  render: (args) => {
    const [value, setValue] = useState(args.chosen);
    return (
      <div className="pt-72 pl-40">
        <EffortPicker
          {...args}
          chosen={value}
          onChange={(effort) => {
            args.onChange(effort);
            setValue((before) => before && { ...before, effort });
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof EffortPicker>;

export default meta;

type Story = StoryObj<typeof meta>;

/** With none chosen it is low, which is what the gateway answers at. */
export const Level: Story = {
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('button', { name: 'Effort: Low' }));
    await expect(await screen.findByRole('menuitemradio', { name: 'Low' })).toBeChecked();
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    await expect(args.onChange).toHaveBeenLastCalledWith('high');
    await expect(await screen.findByRole('button', { name: 'Effort: High' })).toBeInTheDocument();
  },
};

export const NothingToChoose: Story = {
  args: { model: base },
  play: async () => {
    await expect(screen.queryByRole('button', { name: /Effort/ })).toBeNull();
  },
};

/** Another model keeps the effort and the speed it takes, and drops what it does not. */
export const Keeping: Story = {
  play: async () => {
    if (!base || !model) throw new Error('No model');
    const plain = { ...base, id: 'plain', reasoningEfforts: ['low'], fast: false };
    const accounts = [{ ...account(), models: [model, plain] }];
    const before = { ...chosen, effort: 'max', fast: true };
    const to = (id: string) => keepingPace(accounts, { accountId: 'account-1', model: id }, before);
    await expect(to(model.id)).toMatchObject({ effort: 'max', fast: true });
    await expect(to('plain')).toMatchObject({
      model: 'plain',
      effort: null,
      fast: false,
    });
  },
};
