import type { AgentSummary, RunView, ThreadSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { useLiveThreads } from '../../hooks/useThreads';
import { defaultBot, encodeBot } from '../../lib/botAvatar';
import { useSeenStore } from '../../stores/seenStore';
import { message, mockThreads, run, THREAD } from '../../storybook/threads';
import { AgentList } from './AgentList';

const agent = (id: string, name: string): AgentSummary => ({
  id,
  name,
  description: '',
  avatar: encodeBot(defaultBot),
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  role: 'developer',
  instructions: null,
  viewers: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

const thread = (
  id: string,
  title: string | null,
  extra: Partial<ThreadSummary> = {},
): ThreadSummary => ({
  id,
  seq: 10,
  kind: 'dm',
  title,
  createdBy: 'owner',
  origin: null,
  createdAt: '2026-01-01T00:00:00Z',
  lastMessageAt: '2026-01-01T00:00:00Z',
  parentThreadId: null,
  participants: [
    { kind: 'agent', id: 'agent-synthetic-1', label: null, joinedAt: '2026-01-01T00:00:00Z' },
  ],
  ...extra,
});

const home = thread(THREAD, null, { seq: 1 });
const NEWS = '2026-03-01T00:00:00Z';
let gateway: ReturnType<typeof mockThreads>;

function holds(threads: ThreadSummary[], runs: RunView[] = []) {
  gateway = mockThreads();
  useSeenStore.setState({ since: '2026-02-01T00:00:00Z', seen: {} });
  mocked(gateway.api.listThreads).mockResolvedValue({ items: threads, nextCursor: null });
  mocked(gateway.api.listCurrentRuns).mockResolvedValue({ items: runs });
}

function Live(args: Parameters<typeof AgentList>[0]) {
  useLiveThreads(args.gatewayUrl);
  return (
    <div className="flex h-80 w-64 bg-canvas text-ink">
      <AgentList {...args} />
    </div>
  );
}

const meta = {
  title: 'Components/Sidebar/Agent List',
  component: AgentList,
  render: (args) => <Live {...args} />,
  args: {
    gatewayUrl: 'http://example.test',
    agents: [agent('agent-synthetic-1', 'Mira'), agent('agent-synthetic-2', 'Theo')],
    selectedId: 'agent-synthetic-2',
    openThreadId: undefined,
    configuring: false,

    onSelect: fn(),
    onConfigure: fn(),
    onCreate: fn(),
  },
} satisfies Meta<typeof AgentList>;

export default meta;
type Story = StoryObj<typeof meta>;

const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

/** What goes on is told by the gateway at first, and by what is heard after. */
export const Works: Story = {
  beforeEach: () => holds([home], [run('running')]),
  play: async () => {
    await waitFor(() => expect(row('Mira')).toHaveTextContent('Working…'));
    await expect(row('Theo')).not.toHaveTextContent('Working…');
    gateway.hear({
      type: 'run.delta',
      runId: 'run-1',
      threadId: THREAD,
      text: 'Hello',
      restarted: false,
    });
    await waitFor(() => expect(row('Mira')).toHaveTextContent('Writing…'));
    const later = { updatedAt: '2026-01-02T00:00:00Z' };
    gateway.hear({ type: 'run.updated', ...run('waiting', later) });
    gateway.hear({
      type: 'message.created',
      ...message(3, 'agent', 'Hello', { createdAt: '2026-01-02T00:00:00Z' }),
    });
    await waitFor(() => expect(row('Mira')).toHaveTextContent('Waiting for its subagents…'));
    gateway.hear({ type: 'run.updated', ...run('done', { updatedAt: '2026-01-03T00:00:00Z' }) });
    await waitFor(() => expect(row('Mira').textContent).toBe('Mira'));
  },
};

/** A conversation apart from the home is there while it goes on or has something unread. */
export const WorkUnderIt: Story = {
  beforeEach: () =>
    holds(
      [
        thread('a', 'Fix the import'),
        thread('b', 'Review of 142', { seq: 11, lastMessageAt: NEWS }),
        thread('c', 'Long done', { seq: 12 }),
        thread('d', 'Subagent: look', { seq: 13, lastMessageAt: NEWS, parentThreadId: THREAD }),
        thread('e', 'A group', { seq: 14, lastMessageAt: NEWS, kind: 'group' }),
        thread('f', 'It broke', { seq: 15, lastMessageAt: NEWS }),
        home,
      ],
      [run('failed', { id: 'r2', threadId: 'f' }), run('running', { id: 'r1', threadId: 'a' })],
    ),
  play: async ({ args }) => {
    const list = await screen.findByRole('list', { name: 'What Mira works on' });
    const names = () =>
      within(list)
        .getAllByRole('button')
        .map((item) => item.textContent);
    await expect(names()).toEqual([
      'Fix the importworking',
      'Review of 142unread',
      'It brokefailed',
    ]);
    await userEvent.click(within(list).getByRole('button', { name: /Review/ }));
    await expect(args.onSelect).toHaveBeenLastCalledWith('agent-synthetic-1', 'b');
    // Read, it is gone.
    useSeenStore.getState().look({ id: 'b', lastMessageAt: NEWS });
    await waitFor(() => expect(names()).toEqual(['Fix the importworking', 'It brokefailed']));
  },
};

/** What is said in a home nobody looks at is marked, and so is what starts while the app is open. */
export const News: Story = {
  beforeEach: () => holds([home]),
  play: async () => {
    await waitFor(() => expect(gateway.api.listThreads).toHaveBeenCalled());
    await expect(row('Mira')).not.toHaveTextContent('unread');
    await waitFor(() => {
      gateway.hear({
        type: 'message.created',
        ...message(5, 'agent', 'Good morning', { createdAt: NEWS }),
      });
      return expect(row('Mira')).toHaveTextContent('unread');
    });
    const opened = thread('new', 'Just opened', { seq: 20, lastMessageAt: NEWS });
    gateway.hear({ type: 'thread.updated', ...opened });
    await expect(await screen.findByRole('button', { name: /Just opened/ })).toBeVisible();
  },
};

/** An open conversation stays in the list with nothing going on in it. */
export const OpenWork: Story = {
  args: { selectedId: 'agent-synthetic-1', openThreadId: 'c' },
  beforeEach: () => holds([home, thread('c', 'Long done')]),
  play: async () => {
    const open = await screen.findByRole('button', { name: 'Long done' });
    await expect(open).toHaveAttribute('aria-current', 'page');
    await expect(row('Mira')).not.toHaveAttribute('aria-current');
  },
};

/** A conversation that cannot be read hides nothing but itself. */
export const OneCannotBeRead: Story = {
  beforeEach: () => {
    holds([], [run('running', { threadId: 'gone' })]);
    mocked(gateway.api.readThreadSummary).mockRejectedValue(new Error('not found'));
  },
  play: async () => {
    await waitFor(() => expect(row('Mira')).toHaveTextContent('Working…'));
  },
};

/** In each row, for whoever may change the agent, the way to its settings. */
export const Configures: Story = {
  args: {
    agents: [agent('agent-synthetic-1', 'Mira'), { ...agent('b', 'Theo'), canManage: false }],
  },
  beforeEach: () => holds([home]),
  play: async ({ args }) => {
    const gear = await screen.findByRole('button', { name: 'Settings of Mira' });
    await expect(gear).toHaveStyle({ opacity: '0' });
    // Reached by the keyboard it shows itself, as it does under the pointer.
    row('Mira').focus();
    await waitFor(() => expect(gear).toHaveStyle({ opacity: '1' }));
    await userEvent.click(gear);
    await expect(args.onConfigure).toHaveBeenCalledWith('agent-synthetic-1');
    await expect(args.onSelect).not.toHaveBeenCalled();
    await expect(screen.queryByRole('button', { name: 'Settings of Theo' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'New agent' }));
    await expect(args.onCreate).toHaveBeenCalledOnce();
  },
};

export const Configuring: Story = {
  args: { selectedId: 'agent-synthetic-1', configuring: true },
  beforeEach: () => holds([home]),
  play: async () => {
    const gear = await screen.findByRole('button', { name: 'Settings of Mira' });
    await expect(gear).toHaveAttribute('aria-current', 'page');
    await expect(gear).toHaveStyle({ opacity: '1' });
    await expect(row('Mira')).not.toHaveAttribute('aria-current');
  },
};
