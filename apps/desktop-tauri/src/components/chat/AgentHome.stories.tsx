import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { useLiveThreads } from '../../hooks/useThreads';
import { refreshed, toolUses, unanswered, withRun } from '../../lib/thread';
import { message, mockThreads, run, THREAD } from '../../storybook/threads';
import { AgentHome } from './AgentHome';

const agent: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  role: 'developer',
  instructions: null,
  viewers: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

// Each story its own gateway: what one left in the cache is not the next one's.
let gateways = 0;

function Live(props: Parameters<typeof AgentHome>[0]) {
  useLiveThreads(props.gatewayUrl);
  return (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <AgentHome {...props} />
    </div>
  );
}

const meta = {
  title: 'Components/Chat/Agent Home',
  component: AgentHome,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: '', agent, entering: false },
  render: (args) => <Live {...args} />,
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://gateway-${gateways}.test`;
  },
} satisfies Meta<typeof AgentHome>;

export default meta;

type Story = StoryObj<typeof meta>;

const field = () => screen.findByRole('textbox', { name: 'Message Mira' });
const talk = [
  message(1, 'member', 'What changed in the last release?'),
  message(2, 'agent', 'Mostly the shell: three columns, each with its own toolbar.'),
];
let gateway: ReturnType<typeof mockThreads>;

export const FirstMessage: Story = {
  beforeEach: () => {
    gateway = mockThreads();
  },
  play: async () => {
    const box = await field();
    await expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    await userEvent.type(box, 'Hello{Shift>}{Enter}{/Shift}there{Enter}');
    await expect(await screen.findByText(/Hello\s+there/)).toBeInTheDocument();
    await expect(box).toHaveValue('');
    // The same field: leaving the empty screen did not take the focus from it.
    await expect(await field()).toBe(box);
    await expect(box).toHaveFocus();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Thinking…'));
    gateway.hear({ type: 'run.delta', runId: 'run-1', threadId: THREAD, text: 'Hi, ' });
    gateway.hear({ type: 'run.delta', runId: 'run-1', threadId: THREAD, text: 'Mira is here.' });
    await expect(await screen.findByText('Hi, Mira is here.')).toBeInTheDocument();
    gateway.hear({ type: 'message.created', ...message(91, 'agent', 'Hi, Mira is here.') });
    gateway.hear({
      type: 'run.updated',
      ...run('done', {
        createdAt: '2026-01-01T00:15:01.000Z',
        updatedAt: '2026-01-01T00:16:00.000Z',
      }),
    });
    // What was heard in pieces and what came whole are one message.
    await waitFor(() => expect(screen.getAllByText('Hi, Mira is here.')).toHaveLength(1));
    // The answer was asked for with the message, and not again.
    await expect(mocked(gateway.api.postMessage).mock.calls[0][4]).toBe('agent-synthetic-1');
    await expect(gateway.api.startRun).not.toHaveBeenCalled();
  },
};

export const WritesWhileItWorks: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('running')]);
  },
  play: async () => {
    const box = await field();
    await expect(await screen.findByRole('button', { name: 'Stop Mira' })).toBeEnabled();
    await userEvent.type(box, 'And the old one?');
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await expect(gateway.api.postMessage).toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop Mira' }));
    await expect(gateway.api.stopRun).toHaveBeenCalled();
  },
};

/** A message that does not go is kept, and sent again with its own key, so it is never two. */
export const SendFailsAndIsSentAgain: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('done')]);
    mocked(gateway.api.postMessage).mockRejectedValueOnce(new Error('The gateway is away.'));
  },
  play: async () => {
    await userEvent.type(await field(), 'Are you there?{Enter}');
    await expect(await screen.findByRole('alert')).toHaveTextContent('The gateway is away.');
    await expect(gateway.api.startRun).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await expect(screen.getAllByText('Are you there?')).toHaveLength(1);
    const keys = mocked(gateway.api.postMessage).mock.calls.map((call) => call[3]);
    await expect(keys).toHaveLength(2);
    await expect(keys[0]).toBe(keys[1]);
  },
};

export const RunFails: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk.slice(0, 1), [run('failed', { error: 'over the monthly limit' })]);
  },
  play: async () => {
    await expect(await screen.findByRole('alert')).toHaveTextContent('over the monthly limit');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await expect(gateway.api.startRun).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  },
};

/** Written between a run's last look and its end: nobody would answer it. */
export const TooLateForTheRun: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('running')]);
  },
  play: async () => {
    await field();
    gateway.hear({ type: 'message.created', ...message(3, 'member', 'One more thing') });
    const ended = run('done', { updatedAt: '2026-01-01T00:01:00.000Z' });
    gateway.hear({ type: 'run.updated', ...ended });
    await waitFor(() => expect(gateway.api.startRun).toHaveBeenCalledTimes(1));
    // Heard again, as a replay does, it is not asked for again.
    gateway.hear({ type: 'run.updated', ...ended });
    await expect(gateway.api.startRun).toHaveBeenCalledTimes(1);
  },
};

export const ToolsAndReconnecting: Story = {
  beforeEach: () => {
    gateway = mockThreads(
      [
        ...talk,
        message(3, 'system', 'A round: look over your usual work.'),
        message(4, 'agent', 'Let me look.', {
          parts: [
            { type: 'text', text: 'Let me look.' },
            { type: 'toolCall', id: 'a', name: 'read_file', input: '{}' },
            { type: 'toolCall', id: 'b', name: 'shell', input: '{}' },
            { type: 'toolCall', id: 'c', name: 'web_search', input: '{}' },
          ],
        }),
        message(5, 'agent', '', {
          parts: [
            { type: 'toolResult', id: 'a', text: 'ok', isError: false },
            { type: 'toolResult', id: 'b', text: 'no', isError: true },
          ],
        }),
      ],
      [run('running')],
    );
  },
  play: async () => {
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('web search…'));
    gateway.connect('lost');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reconnecting…'));
    gateway.connect('live');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('web search…'));
  },
};

export const ChooseModel: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('done')]);
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('combobox', { name: 'Model: Model A' }));
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search models' }), 'opus');
    await userEvent.keyboard('{Enter}');
    await expect(gateway.api.saveAgentModel).toHaveBeenCalledWith(expect.any(String), agent.id, {
      accountId: 'account-1',
      model: 'claude-opus-next',
      effort: null,
      fast: false,
      compactAt: null,
    });
    // Picking with Enter sends nothing.
    await expect(gateway.api.postMessage).not.toHaveBeenCalled();
    await expect(
      await screen.findByRole('combobox', { name: 'Model: Claude Opus Next' }),
    ).toBeVisible();
  },
};

/** There is no automatic model: an agent that came without one is given one, once, and saved. */
export const StartsWithAModel: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('done')]);
    mocked(gateway.api.readAgentModel).mockResolvedValue({
      accountId: null,
      model: null,
      effort: null,
      fast: false,
      compactAt: null,
    });
  },
  play: async () => {
    await expect(
      await screen.findByRole('combobox', { name: 'Model: Claude Opus Next' }),
    ).toBeVisible();
    await expect(gateway.api.saveAgentModel).toHaveBeenCalledTimes(1);
    await expect(screen.queryByText('Automatic')).toBeNull();
  },
};

/** A command, and not a message: nothing is said to the agent. */
export const Compacts: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('done')]);
  },
  play: async () => {
    const field = await screen.findByRole('textbox', { name: /^Message/ });
    await userEvent.type(field, '/compact{Enter}');
    await expect(gateway.api.compactThread).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      agent.id,
    );
    await expect(gateway.api.postMessage).not.toHaveBeenCalled();
    await expect(field).toHaveValue('');
  },
};

/** Shift+Enter in a list goes on with it, and leaves it on an item with nothing in it. */
export const WritesAList: Story = {
  beforeEach: () => {
    gateway = mockThreads();
  },
  play: async () => {
    const box = await field();
    await userEvent.type(box, '1. One{Shift>}{Enter}{/Shift}');
    await expect(box).toHaveValue('1. One\n2. ');
    await waitFor(() => expect((box as HTMLTextAreaElement).selectionStart).toBe(10));
    await userEvent.type(box, '{Shift>}{Enter}{/Shift}');
    await expect(box).toHaveValue('1. One\n');
  },
};

/** How what is read and what is heard become one account of the thread. */
export const Merging: Story = {
  beforeEach: () => {
    gateway = mockThreads();
  },
  play: async () => {
    const late = message(3, 'member', 'Heard while reading');
    const held = {
      messages: [message(1, 'member', 'Long ago'), late],
      older: null,
      runs: [run('done', { updatedAt: '2026-01-02T00:00:00Z' })],
    };
    const read = { messages: [talk[1] ?? late], older: '2', runs: [run('running')] };
    const both = refreshed(held, read);
    await expect(both.messages.map(({ seq }) => seq)).toEqual([2, 3]);
    await expect(both.older).toBe('2');
    // A reading from before the run ended does not bring it back.
    await expect(both.runs[0]?.state).toBe('done');
    await expect(withRun([], run('queued'))).toHaveLength(1);
    await expect(unanswered({ messages: talk, older: null, runs: [run('done')] })).toBeUndefined();
    await expect(
      unanswered({ messages: [late], older: null, runs: [run('stopped')] }),
    ).toBeUndefined();
    const call = message(4, 'agent', '', {
      parts: [{ type: 'toolCall', id: 'x', name: 'shell', input: '' }],
    });
    await expect(toolUses([call], false).get('x')?.outcome).toBe('dropped');
  },
};
