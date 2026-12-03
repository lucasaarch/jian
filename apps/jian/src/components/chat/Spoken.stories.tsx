import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import { mended, nextShown } from '../../lib/writing';
import { Spoken } from './Spoken';

const answer = `It keeps **the whole conversation**, and \`only\` the last of it is written:

- what was asked, in the words that matter
- what was **decided**, and by whom
- what is left to be done

Then it goes on from there, as if nothing had happened.`;

const meta = {
  title: 'Components/Chat/Spoken',
  component: Spoken,
  args: { text: answer, writing: false },
  decorators: [
    (Story) => (
      <div className="mx-auto min-h-64 w-full max-w-2xl min-w-80 p-6 text-ink sm:w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Spoken>;

export default meta;
type Story = StoryObj<typeof meta>;

const words = (root: HTMLElement) => root.querySelectorAll('.word-in').length;

/** In pieces as a model says it, and whole at the end: the words only ever come in once. */
export const Written: Story = {
  render: function Writes({ text }) {
    const [said, setSaid] = useState(0);
    useEffect(() => {
      const timer = setInterval(() => setSaid((at) => Math.min(at + 14, text.length)), 50);
      return () => clearInterval(timer);
    }, [text]);
    return <Spoken text={text.slice(0, said)} writing={said < text.length} />;
  },
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(words(canvasElement)).toBeGreaterThan(3));
    const first = canvasElement.querySelector('.word-in');
    await waitFor(() => expect(canvas.getAllByRole('listitem')).toHaveLength(3), { timeout: 5000 });
    // What came in is what is there: nothing is made again while the rest is written.
    await expect(canvasElement.querySelector('.word-in')).toBe(first);
    await waitFor(() => expect(canvasElement).toHaveTextContent('as if nothing had happened.'), {
      timeout: 5000,
    });
    // Over, it is text as any other.
    await waitFor(() => expect(words(canvasElement)).toBe(0), { timeout: 5000 });
    await expect(canvas.getByText('the whole conversation').tagName).toBe('STRONG');
  },
};

/** What was said before anyone looked is not said again. */
export const ReadLater: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(words(canvasElement)).toBe(0);
    await expect(canvas.getByText('what is left to be done')).toBeVisible();
  },
};

export const HalfWay: Story = {
  play: async () => {
    for (const [half, whole] of [
      ['It is **bol', 'It is **bol**'],
      ['It is **', 'It is '],
      ['It is **bold*', 'It is **bold**'],
      ['It is **bold**', 'It is **bold**'],
      ['Run `cargo te', 'Run `cargo te`'],
      ['Run `cargo test`', 'Run `cargo test`'],
      ['**One**\n- two', '**One**\n- two'],
      ['```sh\nls **', '```sh\nls **'],
      ['', ''],
    ])
      await expect(mended(half ?? '')).toBe(whole);
    // Whole words, all of it in the end, and never a wait for a word that may not end.
    await expect(nextShown('one two three', 0, true)).toBe(4);
    await expect(nextShown('one', 0, true)).toBe(0);
    await expect(nextShown('one', 0, false)).toBe(3);
    await expect(nextShown('x'.repeat(80), 0, true)).toBe(80);
    let shown = 0;
    for (let tick = 0; tick < 400; tick += 1) shown = nextShown(answer, shown, false);
    await expect(shown).toBe(answer.length);
  },
};
