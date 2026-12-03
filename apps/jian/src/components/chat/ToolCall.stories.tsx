import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor } from 'storybook/test';
import type { ToolUse } from '../../lib/thread';
import { toolDetails, toolSubject } from '../../lib/toolCalls';
import { ToolCall } from './ToolCall';

const use = (name: string, input: unknown, extra: Partial<ToolUse> = {}): ToolUse => ({
  id: 'call-1',
  name,
  outcome: 'done',
  input: JSON.stringify(input),
  result: null,
  ms: null,
  ...extra,
});

const meta = {
  title: 'Components/Chat/Tool Call',
  component: ToolCall,
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl min-w-80 p-6 text-ink sm:w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ToolCall>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Command: Story = {
  args: {
    use: use(
      'shell',
      { command: 'cargo test -p jian-core' },
      { result: '42 tests passed', ms: 12_400 },
    ),
  },
  play: async ({ canvas }) => {
    const row = canvas.getByRole('button', { name: /Ran/ });
    await expect(row).toHaveTextContent('cargo test -p jian-core');
    await expect(row).toHaveTextContent('12s');
    await expect(canvas.queryByText('42 tests passed')).toBeNull();
    await userEvent.click(row);
    await waitFor(() => expect(canvas.getByText('42 tests passed')).toBeVisible());
    await userEvent.click(row);
    await waitFor(() => expect(canvas.queryByText('42 tests passed')).toBeNull());
  },
};

export const Change: Story = {
  args: {
    use: use('edit_file', {
      files: [
        { path: 'src/a.rs', replacements: [{ old: 'let a = 1;', new: 'let a = 2;\nlet b = a;' }] },
        { path: 'src/b.rs', replacements: [{ old: 'gone', new: '' }] },
      ],
    }),
  },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Edited/ }));
    // Its words are apart once it is colored, which takes a moment.
    await waitFor(() => expect(canvasElement).toHaveTextContent('let a = 2;'));
    await expect(canvas.getAllByText('src/b.rs')).toHaveLength(1);
  },
};

export const Working: Story = {
  args: { use: use('search_files', { pattern: 'fn main' }, { outcome: 'working' }) },
};

export const Failed: Story = {
  args: {
    use: use('shell', { command: 'make' }, { outcome: 'failed', result: 'make: no target' }),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /failed/ }));
    await waitFor(() => expect(canvas.getByText('make: no target')).toBeVisible());
  },
};

/** A tool of a connected account is shown by its own name, with what it was given as it was. */
export const OfAnAccount: Story = {
  args: {
    use: use('github__acme__create_issue', { title: 'It broke', labels: ['bug'] }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button')).toHaveTextContent('create issueIt broke');
  },
};

/** What was done in a page is said as it was done, and not by the number it was asked by. */
export const InAPage: Story = {
  args: {
    use: use(
      'browser_act',
      { action: 'click', on: 12 },
      {
        result:
          'https://atlas.example/\nAtlas\n\nPressed "Add to the list".\n[1] link "Pressed flowers"\n',
      },
    ),
  },
  render: (args) => (
    <div className="grid gap-4">
      <ToolCall {...args} />
      <ToolCall
        use={use(
          'browser_act',
          { action: 'click', on: 12 },
          {
            outcome: 'failed',
            result:
              '"Pay now" was not pressed: it may spend or move money, and that is the person\'s.',
          },
        )}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    const [done, failed] = canvas.getAllByRole('button');
    await expect(done).toHaveTextContent('Pressed "Add to the list"');
    await expect(canvas.queryByText('flowers')).not.toBeInTheDocument();
    await expect(failed).toHaveTextContent('Used the page');
  },
};

export const NothingToShow: Story = {
  args: { use: use('browser_close', {}, { outcome: 'dropped' }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button')).toHaveAttribute('aria-disabled', 'true');
    await expect(canvas.getByText('not finished')).toBeVisible();
  },
};

/** Whatever a model writes as input, the row is there. */
export const Unreadable: Story = {
  args: { use: use('shell', null, { input: '{"command": "ls', result: 'a.rs' }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Ran' })).toBeEnabled();
    await expect(toolSubject('[1, 2]')).toBeNull();
    await expect(toolDetails('edit_file', '{"files": 3, "path": 7}')).toHaveLength(1);
    await expect(toolDetails('apply_patch', '{"patch": "+++ b/a\\n-old\\n+new\\n same"}')).toEqual([
      {
        kind: 'diff',
        title: null,
        lines: [
          { sign: '+', text: '++ b/a' },
          { sign: '-', text: 'old' },
          { sign: '+', text: 'new' },
          { sign: ' ', text: 'same' },
        ],
      },
    ]);
  },
};

/** On the screen it says what was done there, and what was typed or pressed. */
export const OnTheScreen: Story = {
  args: { use: use('computer', { action: 'type', text: 'Quarterly report\nsecond line' }) },
  render: (args) => (
    <div className="grid gap-4">
      <ToolCall {...args} />
      <ToolCall use={use('computer', { action: 'screenshot' }, { result: '1470x956 pixels' })} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: /Typed/ })).toHaveTextContent(
      'TypedQuarterly report',
    );
    await expect(canvas.getByRole('button', { name: /Looked at the screen/ })).toBeVisible();
  },
};
