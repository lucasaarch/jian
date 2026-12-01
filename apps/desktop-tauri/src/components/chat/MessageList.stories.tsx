import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import type { Block } from '../../lib/blocks';
import { mockThreads } from '../../storybook/threads';
import { MessageList } from './MessageList';

const said = (id: string, text: string, author = 'member'): Block => ({
  type: 'person',
  id,
  text,
  author,
  edited: false,
  files: [],
  plain: true,
});

const meta = {
  title: 'Components/Chat/Message List',
  component: MessageList,
  args: {
    gatewayUrl: 'http://messages.test',
    threadId: 'thread-synthetic',
    agent: {
      name: 'Mira',
      avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
    },
    blocks: [said('1', 'What changed?'), { type: 'text', id: '2', text: 'Mostly the **shell**.' }],
    arrived: new Set<string | null>(),
    outgoing: [],
    speech: undefined,
    voiced: {},
    account: 'member',
    working: false,
    onWriting: fn(),
    actions: {
      onRetry: fn(),
      onAnswer: fn(),
      onChooseMachine: fn(async () => {}),
      onOpenArtifact: fn(),
      onEdit: fn(async () => {}),
      onDelete: fn(async () => {}),
      onOpenSubagent: fn(),
      onStopSubagent: fn(),
    },
  },
  beforeEach: () => {
    mockThreads();
  },
  decorators: [
    (Story) => (
      <div className="w-[44rem] max-w-full p-6 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof MessageList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Talk: Story = {
  play: async () => {
    await expect(screen.getByRole('log', { name: 'Conversation' })).toBeInTheDocument();
    await expect(screen.getByText('What changed?')).toBeInTheDocument();
    await expect(await screen.findByText('shell')).toBeInTheDocument();
  },
};

/** What is the person's may be changed by them, and not while the agent is at it. */
export const WhileItWorks: Story = {
  args: { working: true },
  play: async () => {
    await expect(screen.queryByRole('button', { name: 'More about this message' })).toBeNull();
  },
};

export const SomebodyElses: Story = {
  args: { blocks: [said('1', 'Me too.', 'somebody-else')] },
  play: async () => {
    await expect(screen.queryByRole('button', { name: 'More about this message' })).toBeNull();
  },
};

/** One on its way is there at once; one that could not go says so, and is sent again. */
export const OnTheirWay: Story = {
  args: {
    outgoing: [
      { clientKey: 'a', text: 'On its way', files: [], error: null },
      { clientKey: 'b', text: 'Not gone', files: [], error: 'The gateway is away.' },
    ],
  },
  play: async ({ args }) => {
    await expect(screen.getByText('On its way')).toBeInTheDocument();
    await expect(screen.getByRole('alert')).toHaveTextContent('The gateway is away.');
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await expect(args.actions.onRetry).toHaveBeenCalledWith(args.outgoing[1]);
  },
};

/** Come back from the gateway, it is not shown twice. */
export const Arrived: Story = {
  args: {
    arrived: new Set<string | null>(['a']),
    outgoing: [{ clientKey: 'a', text: 'What changed?', files: [], error: null }],
  },
  play: async () => {
    await expect(screen.getAllByText('What changed?')).toHaveLength(1);
  },
};

export const FromTheSystem: Story = {
  args: { blocks: [{ type: 'system', id: '1', text: 'Theo joined the conversation.' }] },
};
