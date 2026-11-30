import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { answerText, questionsOf } from '../../lib/questions';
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
    await expect(canvas.getByRole('button', { name: 'Answer' })).toBeDisabled();
    await userEvent.click(canvas.getByText('Redis'));
    await expect(canvas.getByRole('radio', { name: 'Redis' })).toBeChecked();
    await userEvent.click(canvas.getByRole('button', { name: 'Answer' }));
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
    await userEvent.click(canvas.getByText('Postgres'));
    await userEvent.click(canvas.getByRole('button', { name: 'Next' }));
    await userEvent.click(canvas.getByText('Tests'));
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }));
    await expect(canvas.getByRole('radio', { name: 'Postgres' })).toBeChecked();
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
    await userEvent.click(canvas.getByText('Postgres'));
    await userEvent.click(canvas.getByRole('radio', { name: 'Something else' }));
    await expect(canvas.getByRole('radio', { name: 'Postgres' })).not.toBeChecked();
    const own = await canvas.findByRole('textbox', { name: 'Your answer' });
    await expect(canvas.getByRole('button', { name: 'Answer' })).toBeDisabled();
    // A number is one of what is written here, and not the option it stands before.
    await userEvent.type(own, 'SQLite 2{Enter}');
    await expect(args.onAnswer).toHaveBeenCalledWith('SQLite 2');
  },
};

export const ByKeyboard: Story = {
  play: async ({ canvas, args }) => {
    canvas.getByRole('radio', { name: 'Postgres' }).focus();
    await userEvent.keyboard('3');
    await expect(canvas.getByRole('radio', { name: 'In memory' })).toBeChecked();
    await userEvent.keyboard('{Enter}');
    await expect(args.onAnswer).toHaveBeenCalledWith('In memory');
  },
};

export const Answered: Story = {
  args: {
    questions: [database, checks],
    answer: answerText([database, checks], [['Redis'], ['Formatting', 'Tests']]),
  },
  play: async ({ canvas }) => {
    const picked = canvas.getAllByText('Picked:').map((mark) => mark.parentElement?.textContent);
    await expect(picked).toEqual(['Picked:Redis', 'Picked:Formatting', 'Picked:Tests']);
    await expect(canvas.queryByRole('button')).toBeNull();
  },
};

export const AnsweredInOwnWords: Story = {
  args: { answer: 'Use whatever is already there' },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText('Picked:')).toBeNull();
  },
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
  },
};
