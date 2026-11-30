import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { diffOf, hunksOf } from '../../lib/diff';
import { languageNamed, languageOf, loadHighlight } from '../../lib/highlight';
import { CodeViewer, DiffViewer } from './CodeViewer';

const source = `import { useState } from 'react';

/** How many times it was pressed,
 * and nothing else. */
export function Counter({ from = 0 }: { from?: number }) {
  const [count, setCount] = useState(from);
  return <button onClick={() => setCount(count + 1)}>{\`Pressed \${count} times\`}</button>;
}`;

const page = `<!doctype html>
<style>
  :root { --bg: #0b0d12; }
  body { background: var(--bg); padding: 24px; }
</style>
<a href="#top" class="link">Up</a>
<script>const at = 1; // here</script>`;

const meta = {
  title: 'Components/Code/Viewer',
  component: CodeViewer,
  parameters: { layout: 'fullscreen' },
  args: { text: source, language: 'typescript', className: 'h-dvh py-4', label: 'Counter' },
  decorators: [
    (Story) => (
      <div className="min-h-dvh bg-canvas text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CodeViewer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Told apart, and still the very text it was: what is copied is the code and not its numbers. */
export const Component: Story = {
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('.hljs-keyword')).not.toBeNull());
    const read = [...canvas.getByLabelText('Counter').querySelectorAll('.flex-1')];
    await expect(read.map((line) => line.textContent).join('\n')).toBe(source);
    // What goes over several lines is what it is in each of them.
    await expect(read[2]?.firstElementChild).toHaveClass('hljs-comment');
    await expect(read[3]?.firstElementChild).toHaveClass('hljs-comment');
  },
};

export const Page: Story = {
  args: { text: page, language: 'xml', label: 'Page' },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('.hljs-tag')).not.toBeNull());
  },
};

export const OfNoLanguage: Story = {
  args: { text: 'Only words,\n\nand no language.', language: '' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/and no language/)).toBeVisible();
  },
};

/** Ten thousand lines, of which the screen lays out the few it shows. */
export const Long: Story = {
  args: { text: Array.from({ length: 10_000 }, (_, at) => `const line${at} = ${at};`).join('\n') },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('10000')).toBeInTheDocument();
  },
};

export const Changes: Story = {
  render: () => (
    <DiffViewer
      label="Changes"
      numbers
      language="typescript"
      lines={diffOf(
        source,
        source.replace('from = 0', 'from = 1').replace('export ', 'export default '),
      )}
      className="h-dvh py-4"
    />
  ),
  play: async ({ canvas, canvasElement }) => {
    await expect(canvasElement.querySelectorAll('.bg-good\\/12')).toHaveLength(1);
    await expect(canvasElement.querySelectorAll('.bg-bad\\/12')).toHaveLength(1);
    await expect(canvas.getByText('1 line as it was')).toBeVisible();
  },
};

const said = (before: string, after: string) =>
  diffOf(before.replaceAll(' ', '\n'), after.replaceAll(' ', '\n'))
    .map(({ sign, text }) => `${sign}${text}`)
    .join(' ');

export const Telling: Story = {
  play: async () => {
    await expect(said('a b c', 'a b c')).toBe(' a  b  c');
    await expect(said('a b c', 'a x c')).toBe(' a -b +x  c');
    await expect(said('a b c', 'a c')).toBe(' a -b  c');
    await expect(said('a c', 'a b c')).toBe(' a +b  c');
    await expect(said('a b c a b b a', 'c b a b a c')).toBe('-a -b  c +b  a  b -b  a +c');
    // Whatever was changed, both texts can be had back out of what is said of it.
    let seed = 7;
    const random = (under: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * under);
    };
    for (let round = 0; round < 200; round += 1) {
      const text = () => Array.from({ length: random(12) }, () => 'abc'[random(3)]).join('\n');
      const [before, after] = [text(), text()];
      const lines = diffOf(before, after);
      const side = (without: string) =>
        lines.flatMap(({ sign, text: line }) => (sign === without ? [] : [line])).join('\n');
      await expect([side('+'), side('-')]).toEqual([before, after]);
    }
    const far = diffOf(
      Array.from({ length: 5000 }, (_, at) => `a${at}`).join('\n'),
      Array.from({ length: 5000 }, (_, at) => `b${at}`).join('\n'),
    );
    await expect(far).toHaveLength(10_000);
    const [first, second] = hunksOf(
      diffOf('1\n2\n3\n4\n5\n6\n7\n8\n9', '0\n2\n3\n4\n5\n6\n7\n8\nx'),
      1,
    );
    await expect(first?.lines.map(({ before, after }) => [before, after])).toEqual([
      [1, null],
      [null, 1],
      [2, 2],
    ]);
    await expect(second?.skipped).toBe(5);
  },
};

export const Languages: Story = {
  play: async () => {
    await expect(['src/a.TSX', 'C:\\x\\b.rs', 'Dockerfile', 'notes', null].map(languageOf)).toEqual(
      ['typescript', 'rust', 'bash', '', ''],
    );
    await expect(['ts', 'tsx title="a"', 'shell', 'Rust', undefined].map(languageNamed)).toEqual([
      'typescript',
      'typescript',
      'bash',
      'rust',
      '',
    ]);
    const highlight = await loadHighlight();
    // One that is not known, and one too long to be told apart, are as they were.
    await expect(highlight('a < b', 'klingon')).toEqual([[{ text: 'a < b', className: '' }]]);
    await expect(highlight('let a;'.repeat(40_000), 'rust')[0]).toHaveLength(1);
  },
};
