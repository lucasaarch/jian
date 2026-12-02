import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { answersIn, questionsOf } from '../../lib/questions';
import { Question } from './Question';

const database = {
  question: 'Where should the sessions be kept?',
  multiple: false,
  options: [
    { label: 'Postgres', detail: 'What the rest already uses. Nothing new to run.' },
    { label: 'Redis', detail: 'Faster, and one more service to keep up.' },
    { label: 'In memory', detail: null },
  ],
};
const checks = {
  question: 'Which checks should run before each push?',
  multiple: true,
  options: [
    { label: 'Formatting', detail: null },
    { label: 'Tests', detail: null },
    { label: 'Types', detail: null },
  ],
};

/** A card that is answered as it would be in the conversation. */
function Answering(args: ComponentProps<typeof Question>) {
  const [answer, setAnswer] = useState<string | null>(null);
  return <Question {...args} answer={answer} onAnswer={setAnswer} />;
}

const meta = {
  title: 'Components/Chat/Question',
  component: Question,
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl min-w-80 p-6 text-ink sm:w-2xl">
        <Story />
      </div>
    ),
  ],
  args: { questions: [database], answer: null, onAnswer: fn() },
} satisfies Meta<typeof Question>;

export default meta;
type Story = StoryObj<typeof meta>;

export const One: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByText('Redis'));
    await expect(args.onAnswer).toHaveBeenCalledTimes(1);
    await expect(args.onAnswer).toHaveBeenCalledWith('Redis');
  },
};

export const SeveralPicks: Story = {
  args: { questions: [checks] },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Tests' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Types' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Tests' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Formatting' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Answer' }));
    await expect(args.onAnswer).toHaveBeenCalledWith('Types; Formatting');
  },
};

/** One at a time, and what was picked is still there on the way back. */
export const SeveralQuestions: Story = {
  args: { questions: [database, checks] },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText('1 of 2')).toBeVisible();
    // Picking one goes on to the next, where the keys go on too.
    await userEvent.click(canvas.getByText('Postgres'));
    await expect(canvas.getByText('2 of 2')).toBeVisible();
    await expect(canvas.getByRole('checkbox', { name: 'Formatting' })).toHaveFocus();
    await userEvent.click(canvas.getByText('Tests'));
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }));
    await expect(canvas.getByRole('button', { name: 'Postgres', pressed: true })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Next' }));
    await expect(canvas.getByRole('checkbox', { name: 'Tests' })).toBeChecked();
    await userEvent.click(canvas.getByRole('button', { name: 'Answer' }));
    await expect(args.onAnswer).toHaveBeenCalledWith(
      `${database.question}\nPostgres\n\n${checks.question}\nTests`,
    );
  },
};

export const SomethingElse: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Something else/ }));
    const own = await canvas.findByRole('textbox', { name: 'Your answer' });
    await expect(canvas.getByRole('button', { name: 'Send answer' })).toBeDisabled();
    // A number is one of what is written here, and not the option it stands before.
    await userEvent.type(own, 'SQLite 2{Enter}');
    await expect(args.onAnswer).toHaveBeenCalledWith('SQLite 2');
  },
};

export const ByKeyboard: Story = {
  play: async ({ canvas, args }) => {
    canvas.getByRole('button', { name: 'Postgres' }).focus();
    await userEvent.keyboard('3');
    await expect(args.onAnswer).toHaveBeenCalledWith('In memory');
  },
};

/** The very card that was answered, at the size it had, with what was picked in it. */
export const Answered: Story = { args: { answer: 'Redis' } };

/** Of a few, and of one, the card is the same size before it is answered and after. */
export const KeepsItsShape: Story = {
  render: (args) => (
    <div className="grid gap-6">
      <Answering {...args} questions={[database, checks]} />
      <Answering {...args} questions={[database]} />
    </div>
  ),
  play: async ({ canvas }) => {
    const [first, second] = canvas.getAllByRole('form');
    const many = within(first as HTMLElement);
    const size = () => {
      const { width, height } = (first as HTMLElement).getBoundingClientRect();
      return [width, height];
    };
    await userEvent.click(many.getByText('Redis'));
    await userEvent.click(many.getByText('Tests'));
    await userEvent.click(many.getByRole('checkbox', { name: 'Something else' }));
    await userEvent.type(await many.findByRole('textbox'), 'A spell check');
    const before = size();
    await userEvent.click(many.getByRole('button', { name: 'Answer' }));
    await expect(await many.findByText('Answered')).toBeVisible();
    await expect(size()).toEqual(before);
    await expect(many.getByRole('checkbox', { name: 'Tests' })).toBeChecked();
    await expect(many.getByRole('textbox')).toHaveValue('A spell check');
    // The other questions are still there to be read.
    await userEvent.click(many.getByRole('button', { name: 'Back' }));
    await expect(many.getByRole('button', { name: 'Redis', pressed: true })).toBeVisible();
    await userEvent.click(many.getByRole('button', { name: 'Next' }));
    await expect(many.getByText('Answered')).toBeVisible();

    const one = within(second as HTMLElement);
    const height = () => (second as HTMLElement).getBoundingClientRect().height;
    const tall = height();
    await userEvent.click(one.getByRole('button', { name: /Something else/ }));
    await userEvent.type(await one.findByRole('textbox'), 'SQLite');
    await expect(height()).toBe(tall);
    await userEvent.click(one.getByRole('button', { name: 'Send answer' }));
    await expect(one.getByRole('textbox')).toHaveValue('SQLite');
    await expect(height()).toBe(tall);
  },
};

export const AnsweredInOwnWords: Story = { args: { answer: 'Use whatever is already there' } };

/** What was written in the conversation instead, and not in the card, answers none of them by name. */
export const AnsweredElsewhere: Story = {
  args: { questions: [database, checks], answer: 'Not now' },
};

export const LongTexts: Story = {
  args: {
    questions: [
      {
        question:
          'The import found 1,204 rows whose address has no country. What should become of them, given that the old system never asked for one?',
        multiple: false,
        options: [
          {
            label: 'Keep them without one',
            detail: 'They can be filled in later, one by one, by whoever knows the person.',
          },
          {
            label: 'Anunlikelylonglabelwithnoplacetobreakitwhichhastobebrokenallthesame',
            detail: null,
          },
        ],
      },
    ],
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth);
  },
};

/** What is no question is not shown as one. */
export const NotAQuestion: Story = {
  args: { questions: [] },
  play: async () => {
    for (const input of [
      '',
      '[]',
      '{"questions":[]}',
      '{"questions":[{"question":"Which?","options":[{"label":"A"}]}]}',
      '{"questions":[{"question":"","options":[{"label":"A"},{"label":"B"}]}]}',
    ])
      await expect(questionsOf(input)).toBeNull();
    await expect(
      questionsOf('{"questions":[{"question":"Which?","options":[{"label":"A"},{"label":"B"}]}]}'),
    ).toHaveLength(1);
    // An option with the sign that stands between answers in its own name is still that option.
    const odd = { ...checks, options: [{ label: 'a; b', detail: null }, ...checks.options] };
    await expect(answersIn([odd], 'a; b')).toEqual([{ picked: ['a; b'], other: null }]);
  },
};
