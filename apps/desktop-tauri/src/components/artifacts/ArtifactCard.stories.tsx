import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { artifactOf } from '../../lib/artifacts';
import type { ToolUse } from '../../lib/thread';
import { artifact, mockArtifacts } from '../../storybook/artifacts';
import { ArtifactCard } from './ArtifactCard';

let gateways = 0;

const meta = {
  title: 'Components/Artifacts/Card',
  component: ArtifactCard,
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl min-w-80 p-6 text-ink sm:w-2xl">
        <Story />
      </div>
    ),
  ],
  args: {
    gatewayUrl: '',
    work: { id: 'art-1', title: 'Landing page', kind: 'html', version: 1 },
    working: false,
    onOpen: fn(),
  },
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://card-${gateways}.test`;
    mockArtifacts([artifact({ title: 'Jian, the page', kind: 'html' })]);
  },
} satisfies Meta<typeof ArtifactCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** By the name it has now, whatever the agent called it. */
export const Made: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Jian, the page/ }));
    await expect(args.onOpen).toHaveBeenCalledWith('art-1');
    await expect(canvas.getByText('Page')).toBeVisible();
  },
};

export const Changed: Story = {
  args: { work: { id: 'art-1', title: null, kind: null, version: 3 } },
};

/** Neither can be opened: one is still being written, and the other is not there any more. */
export const WritingAndGone: Story = {
  render: (args) => (
    <div className="grid gap-4">
      <ArtifactCard
        {...args}
        work={{ id: null, title: 'Landing page', kind: 'html', version: null }}
        working
      />
      <ArtifactCard {...args} work={{ id: 'art-9', title: 'Old page', kind: 'html', version: 1 }} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Writing it…')).toBeVisible();
    await expect(await canvas.findByText('It is not there any more')).toBeVisible();
    for (const button of canvas.getAllByRole('button')) await expect(button).toBeDisabled();
  },
};

/** A call, as the conversation has it. */
const call = (extra: Partial<ToolUse>): ToolUse => ({
  id: 'call-1',
  name: 'create_artifact',
  outcome: 'done',
  input: '{"kind":"html","title":"Page"}',
  result: 'made the artifact `art_1` "Page" (version 1)',
  ms: null,
  ...extra,
});

export const Calls: Story = {
  play: async () => {
    const page = { id: 'art_1', title: 'Page', kind: 'html', version: 1 };
    await expect(artifactOf(call({}))).toEqual(page);
    await expect(artifactOf(call({ outcome: 'working', result: null }))).toEqual({
      ...page,
      id: null,
      version: null,
    });
    const update = {
      name: 'update_artifact',
      input: '{"id":"art_1","edits":[]}',
      result: 'changed the artifact `art_1`: it is now version 12',
    };
    await expect(artifactOf(call(update))).toEqual({
      id: 'art_1',
      title: null,
      kind: null,
      version: 12,
    });
    // A title cannot pass for the rest of what came back.
    const odd = call({ result: 'made the artifact `art_1` "x `art_2` (version 9)" (version 1)' });
    await expect(artifactOf(odd)).toMatchObject({ id: 'art_1', version: 1 });
    for (const none of [
      { outcome: 'failed' as const, result: 'no' },
      { outcome: 'dropped' as const, result: null },
      { result: 'something else' },
      { name: 'read_artifact' },
    ])
      await expect(artifactOf(call(none))).toBeNull();
  },
};
