import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, userEvent } from 'storybook/test';
import { openLink } from '../../platform/openExternalUrl';
import { Markdown } from './Markdown';

const everything = `# A heading
Some words in **bold**, *italics* and ~~struck~~, with \`code --flag\` and [a link](https://example.com/page).
The line after it &amp; one more.

## What was done

1. Read the file
2. Changed **two** things:
   - the first
   - the second
3. Ran the tests

- [x] Written
- [ ] Sent

| File | Lines | State |
|:--|--:|:-:|
| \`src/main.rs\` | 120 | Done |
| \`src/a_module_with_a_long_name.rs\` | 8 | Open |

> A quote, with its own
> second line.

\`\`\`rust
fn main() {
    println!("a line long enough to run past the edge of the column it is in, so that it has to be scrolled to be read");
}
\`\`\`

---

Done.`;

const meta = {
  title: 'Components/Chat/Markdown',
  component: Markdown,
  beforeEach: () => {
    mocked(openLink).mockResolvedValue();
  },
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Markdown>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Everything: Story = {
  args: { text: everything },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { name: 'A heading' })).toBeVisible();
    await expect(canvas.getByText('bold').tagName).toBe('STRONG');
    await expect(canvas.getByText(/after it & one more/)).toBeVisible();
    await expect(canvas.getByRole('columnheader', { name: 'Lines' })).toBeVisible();
    await expect(canvas.getByLabelText('Done')).toBeVisible();
    // Its words are apart once it is colored, which takes a moment.
    const code = canvasElement.querySelector('pre');
    await expect(code).toHaveTextContent('fn main');
    await expect(code).not.toHaveTextContent('```');
    await userEvent.click(canvas.getByRole('link', { name: 'a link' }));
    await expect(openLink).toHaveBeenCalledWith('https://example.com/page');
  },
};

/** Nothing a model writes becomes part of the page, is loaded, or opens what is not a page. */
export const Untrusted: Story = {
  args: {
    text: [
      '<img src="https://evil.example/x.png" onerror="alert(1)"> and <b>tags</b>',
      '<script>alert(1)</script>',
      '![a picture](https://evil.example/leak.png?secret=1)',
      '[run](javascript:alert(1)) [file](file:///etc/passwd) [app](other-app://open)',
      '&lt;script&gt; &#60;b&#62;',
    ].join('\n\n'),
  },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvasElement.querySelector('img, script, b, iframe')).toBeNull();
    await expect(canvas.getByText(/onerror/)).toBeVisible();
    await expect(canvas.getByText('<script> <b>')).toBeVisible();
    const links = canvas.getAllByRole('link').map((link) => link.getAttribute('href'));
    await expect(links).toEqual(['https://evil.example/leak.png?secret=1']);
    await expect(canvas.getByText(/run file app/)).toBeVisible();
  },
};

/** While it is written a block is open: what is there of it is already shown as what it will be. */
export const StillBeingWritten: Story = {
  args: { text: 'Here it is:\n\n```ts\nconst answer = 4' },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('pre code')).toHaveTextContent('const answer = 4');
  },
};

export const CopiesCode: Story = {
  args: { text: '```sh\nmake check\n```' },
  beforeEach: () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { written, writeText: async (text: string) => void written.push(text) },
    });
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Copy code' }));
    await expect(await canvas.findByRole('button', { name: 'Copied' })).toBeVisible();
    await expect((navigator.clipboard as unknown as { written: string[] }).written).toEqual([
      'make check',
    ]);
  },
};

export const LinkThatCannotBeOpened: Story = {
  args: { text: '[a link](https://example.com)' },
  beforeEach: () => {
    mocked(openLink).mockRejectedValue(new Error('refused'));
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('link', { name: 'a link' }));
    await expect(openLink).toHaveBeenCalled();
  },
};
