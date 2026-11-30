import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { type MachineChoice, machinesOf, workOn } from '../../lib/machines';
import { MachineQuestion } from './MachineQuestion';

const cloud: MachineChoice = {
  id: 'gateway',
  name: 'The gateway',
  kind: 'cloud',
  os: 'linux',
  current: true,
};
const laptop: MachineChoice = {
  id: 'mch_1',
  name: 'Ana’s laptop',
  kind: 'connected',
  os: 'macos',
  current: false,
};
const office: MachineChoice = { ...laptop, id: 'mch_2', name: 'Office PC', os: 'windows' };
const rack: MachineChoice = { ...laptop, id: 'mch_3', name: 'Build box', os: 'linux' };

const meta = {
  title: 'Components/Chat/Machine Question',
  component: MachineQuestion,
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl min-w-80 p-6 text-ink sm:w-2xl">
        <Story />
      </div>
    ),
  ],
  args: { machines: [cloud, laptop, office, rack], answer: null, onAnswer: fn(async () => {}) },
} satisfies Meta<typeof MachineQuestion>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Asks: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText('In the cloud, Linux. Where it works now')).toBeVisible();
    await expect(canvas.getByText('Connected, Windows')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Ana’s laptop' }));
    await expect(args.onAnswer).toHaveBeenCalledWith(laptop);
  },
};

export const OnThisComputer: Story = {
  args: {
    machines: [{ ...cloud, name: 'This computer', kind: 'computer', os: 'macos' }, office],
  },
};

export const KeepsItsShape: Story = {
  render: function Answering(args) {
    const [answer, setAnswer] = useState<string | null>(null);
    return (
      <MachineQuestion {...args} answer={answer} onAnswer={async (one) => setAnswer(workOn(one))} />
    );
  },
  play: async ({ canvas }) => {
    const size = () => {
      const { width, height } = canvas.getByRole('form').getBoundingClientRect();
      return [width, height];
    };
    const before = size();
    await userEvent.click(canvas.getByRole('button', { name: 'Office PC' }));
    await expect(await canvas.findByText('Answered')).toBeInTheDocument();
    await expect(size()).toEqual(before);
    await expect(canvas.getByRole('button', { name: 'Office PC', pressed: true })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'The gateway' })).toBeDisabled();
  },
};

/** What was written in the conversation instead is not one of them. */
export const AnsweredElsewhere: Story = {
  args: { answer: 'wherever it is faster' },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { pressed: true })).toBeNull();
  },
};

/** What is no choice of machines is not shown as one. */
export const NotAChoice: Story = {
  play: async () => {
    for (const result of [
      null,
      '',
      'You work on it from here on.',
      '{"asked":"","machines":[{"id":"a","name":"A"},{"id":"b","name":"B"}]}',
      '{"asked":"x","machines":[{"id":"a","name":"A"}]}',
      '{"asked":"x","machines":[{"id":1,"name":"A"},{"id":"b","name":"B"}]}',
    ])
      await expect(machinesOf(result)).toBeNull();
    const read = machinesOf(
      JSON.stringify({ asked: 'x', machines: [cloud, { id: 'b', name: 'B' }] }),
    );
    await expect(read).toEqual([
      cloud,
      { id: 'b', name: 'B', kind: 'connected', os: null, current: false },
    ]);
  },
};
