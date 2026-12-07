import type { ActivityKind, AgentSummary, SubagentView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { useLiveThreads } from '../../hooks/useThreads';
import { refreshed, toolUses, unanswered, withRun } from '../../lib/thread';
import { artifact, mockArtifacts } from '../../storybook/artifacts';
import { message, mockThreads, run, THREAD } from '../../storybook/threads';
import { AgentHome } from './AgentHome';

const agent: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
  role: 'developer',
  instructions: null,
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
  args: { gatewayUrl: '', agent, entering: false, onOpenThread: fn(), onOpenArtifact: fn() },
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
let finishLoading: (() => void) | undefined;

export const LoadingConversation: Story = {
  beforeEach: () => {
    finishLoading = undefined;
    gateway = mockThreads();
    mocked(gateway.api.listMessages).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      return { items: [message(1, 'member', 'Loaded conversation')], nextCursor: null };
    });
  },
  play: async () => {
    await expect(await screen.findByRole('status', { name: 'Loading messages' })).toBeVisible();
    const composer = await field();
    await userEvent.type(composer, 'Wait for the history');
    await userEvent.keyboard('{Enter}');
    await expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    await expect(gateway.api.postMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(finishLoading).toBeDefined());
    finishLoading?.();
    await expect(await screen.findByText('Loaded conversation')).toBeVisible();
    await expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await expect(gateway.api.postMessage).toHaveBeenCalled();
  },
};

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
    // Word by word, and not one that may go on.
    const log = screen.getByRole('log');
    await waitFor(() => expect(log).toHaveTextContent('Hi, Mira is'));
    gateway.hear({ type: 'message.created', ...message(91, 'agent', 'Hi, Mira is here.') });
    gateway.hear({
      type: 'run.updated',
      ...run('done', {
        createdAt: '2026-01-01T00:15:01.000Z',
        updatedAt: '2026-01-01T00:16:00.000Z',
      }),
    });
    // What was heard in pieces and what came whole are one message.
    await waitFor(() => expect(screen.getAllByText('Hi, Mira is here.')).toHaveLength(1), {
      timeout: 3000,
    });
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

const change = async (text: string, action: string) => {
  const row = (await screen.findByText(text)).closest('.group\\/own') as HTMLElement;
  await userEvent.click(within(row).getByRole('button', { name: 'More about this message' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: action }));
};

/** One that has its answer is only written again; the agent reads it so from its next turn on. */
export const EditsAnAnsweredMessage: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('done')]);
  },
  play: async ({ args }) => {
    await change('What changed in the last release?', 'Edit');
    const box = await screen.findByRole('textbox', { name: 'Edit message' });
    await userEvent.clear(box);
    await userEvent.type(box, 'What is new?{Enter}');
    await expect(await screen.findByText('What is new?')).toBeVisible();
    await expect(screen.getByText('Edited')).toBeVisible();
    await expect(gateway.api.editMessage).toHaveBeenCalledWith(
      args.gatewayUrl,
      THREAD,
      'message-1',
      'What is new?',
    );
    await expect(gateway.api.startRun).not.toHaveBeenCalled();
  },
};

/** One nobody answered is answered as it is now. */
export const EditsAnUnansweredMessage: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk.slice(0, 1), [run('stopped')]);
  },
  play: async () => {
    await change('What changed in the last release?', 'Edit');
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Edit message' }),
      ' Briefly.{Enter}',
    );
    await waitFor(() => expect(gateway.api.startRun).toHaveBeenCalledTimes(1));
  },
};

export const DeletesAMessage: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('done')]);
  },
  play: async () => {
    await change('What changed in the last release?', 'Delete');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(screen.queryByText('What changed in the last release?')).toBeNull());
    await expect(screen.getByText(/three columns/)).toBeVisible();
    await expect(gateway.api.startRun).not.toHaveBeenCalled();
  },
};

/** What the agent works on is not changed under it, and what someone outside wrote never is. */
export const ChangesOnlyWhatItMay: Story = {
  beforeEach: () => {
    const theirs = message(3, 'member', 'Me too.', {
      author: { kind: 'external', id: 'whatsapp:+15550100', label: 'Ana' },
    });
    gateway = mockThreads([...talk, theirs], [run('running')]);
  },
  play: async () => {
    await screen.findByText('Me too.');
    await expect(screen.queryByRole('button', { name: 'More about this message' })).toBeNull();
    gateway.hear({
      type: 'run.updated',
      ...run('stopped', { updatedAt: '2026-01-01T00:16:00.000Z' }),
    });
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'More about this message' })).toHaveLength(1),
    );
  },
};

export const RunFails: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk.slice(0, 1), [run('failed', { error: 'over the monthly limit' })]);
  },
  play: async () => {
    await expect(await screen.findByRole('alert')).toHaveTextContent('Over the monthly limit.');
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
            { type: 'toolResult', id: 'a', text: 'ok', isError: false, ms: null },
            { type: 'toolResult', id: 'b', text: 'no', isError: true, ms: null },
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

const asked = message(3, 'agent', 'One thing first.', {
  parts: [
    { type: 'text', text: 'One thing first.' },
    {
      type: 'toolCall',
      id: 'ask-1',
      name: 'ask',
      input: JSON.stringify({
        questions: [{ question: 'Which branch?', options: [{ label: 'main' }, { label: 'next' }] }],
      }),
    },
  ],
});

/** What is picked is the person's own message, and the agent goes on from it. */
export const AsksAndIsAnswered: Story = {
  beforeEach: () => {
    gateway = mockThreads([...talk, asked], [run('done')]);
  },
  play: async () => {
    const form = await screen.findByRole('form', { name: 'Question' });
    await expect(screen.getByRole('status')).toHaveTextContent('Waiting for your answer');
    await userEvent.click(within(form).getByRole('button', { name: 'next' }));
    await expect(gateway.api.postMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'next',
      expect.stringMatching(/^answer:/),
      agent.id,
      [],
    );
    // The card says it. Said again under it, it would be noise.
    await expect(screen.getAllByText('next')).toHaveLength(1);
    await expect(await within(form).findByText('Answered')).toBeVisible();
    await expect(within(form).getByRole('button', { name: 'next' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Asking is over, and is nothing the agent is at.
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Thinking…'));
  },
};

/** Read again, as after a restart or on another device, it is still the card that says it. */
export const AnsweredBefore: Story = {
  beforeEach: () => {
    gateway = mockThreads(
      [
        ...talk,
        asked,
        message(4, 'member', 'next', { clientKey: 'answer:1' }),
        message(5, 'agent', 'On next, then.'),
        // Of a question that is not here, it is all there is to show of it.
        message(6, 'member', 'An older answer', { clientKey: 'answer:2' }),
      ],
      [run('done')],
    );
  },
  play: async () => {
    await expect(
      await screen.findByRole('button', { name: 'next', pressed: true }),
    ).toBeInTheDocument();
    await expect(screen.getAllByText('next')).toHaveLength(1);
    await expect(screen.getByText('An older answer')).toBeVisible();
  },
};

/** The same words, written by hand: they are a message as any other. */
export const AnswersWithTheSameWords: Story = {
  beforeEach: () => {
    gateway = mockThreads([...talk, asked], [run('done')]);
  },
  play: async () => {
    await screen.findByRole('form', { name: 'Question' });
    await userEvent.type(await field(), 'next{Enter}');
    await expect(await screen.findByText('Answered')).toBeVisible();
    await expect(screen.getAllByText('next')).toHaveLength(2);
  },
};

/** An answer that did not go is not lost: it is shown, and goes as the same answer when asked to. */
export const AnswerFailsAndIsSentAgain: Story = {
  beforeEach: () => {
    gateway = mockThreads([...talk, asked], [run('done')]);
    mocked(gateway.api.postMessage).mockRejectedValueOnce(new Error('The gateway is away.'));
  },
  play: async () => {
    const form = await screen.findByRole('form', { name: 'Question' });
    await userEvent.click(within(form).getByRole('button', { name: 'next' }));
    await expect(await screen.findByText('The gateway is away.')).toBeVisible();
    await expect(screen.getAllByText('next')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await expect(await within(form).findByText('Answered')).toBeVisible();
    await expect(screen.getAllByText('next')).toHaveLength(1);
    const [first, second] = mocked(gateway.api.postMessage).mock.calls.map(([, , , key]) => key);
    await expect(second).toBe(first);
  },
};

/** What is written in a card is an answer, whatever it looks like. */
export const AnswersWithACommand: Story = {
  beforeEach: () => {
    gateway = mockThreads([...talk, asked], [run('done')]);
  },
  play: async () => {
    const form = await screen.findByRole('form', { name: 'Question' });
    await userEvent.click(within(form).getByRole('button', { name: /Something else/ }));
    await userEvent.type(await within(form).findByRole('textbox'), '/compact{Enter}');
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalled());
    await expect(gateway.api.compactThread).not.toHaveBeenCalled();
  },
};

/** Writing is an answer too: the question is over, with none of its options picked. */
export const AnswersByWriting: Story = {
  beforeEach: () => {
    gateway = mockThreads([...talk, asked], [run('done')]);
  },
  play: async () => {
    await screen.findByRole('form', { name: 'Question' });
    await userEvent.type(await field(), 'Neither, make a new one{Enter}');
    const form = screen.getByRole('form', { name: 'Question' });
    await expect(await within(form).findByText('Answered')).toBeVisible();
    await expect(within(form).getByRole('textbox')).toHaveValue('Neither, make a new one');
  },
};

const subagent: SubagentView = {
  threadId: 'child',
  parentThreadId: THREAD,
  parentRunId: 'run-1',
  parentCallId: 'spawn-1',
  runId: 'run-2',
  agentId: agent.id,
  brief: 'Read the changelog',
  depth: 1,
  wait: false,
  tier: 'light',
  state: 'running',
  report: null,
  createdAt: '2026-01-01T00:00:00Z',
  finishedAt: null,
};

/** Its report is in its own place, so the line the gateway writes of it is not said again. */
export const Subagents: Story = {
  beforeEach: () => {
    const spawn = JSON.stringify({ brief: subagent.brief, tier: 'light' });
    gateway = mockThreads(
      [
        ...talk,
        message(3, 'agent', '', {
          parts: [
            { type: 'toolCall', id: 'spawn-1', name: 'spawn_subagent', input: spawn },
            { type: 'toolCall', id: 'spawn-2', name: 'spawn_subagent', input: spawn },
          ],
        }),
        message(4, 'system', 'Report from the subagent in conversation child (task: Read):\n\nOk'),
        message(5, 'system', 'Report from the subagent in conversation else (task: Other):\n\nOk'),
      ],
      [run('done')],
    );
    mocked(gateway.api.listSubagents).mockResolvedValue({ items: [subagent] });
  },
  play: async ({ args }) => {
    const card = await screen.findByRole('region', { name: 'Subagent: Read the changelog' });
    await expect(within(card).getByRole('status')).toHaveTextContent('Working…');
    await userEvent.click(within(card).getByRole('button', { name: 'Open' }));
    await expect(args.onOpenThread).toHaveBeenCalledWith('child');
    gateway.hear({
      type: 'subagent.updated',
      ...subagent,
      state: 'done',
      report: 'It has **nine** entries.',
    });
    await waitFor(() => expect(within(card).getByRole('status')).toHaveTextContent('Done'));
    await userEvent.click(within(card).getByRole('button', { name: 'Brief and report' }));
    await expect((await within(card).findByText('nine')).tagName).toBe('STRONG');
    await expect(screen.queryByText(/conversation child/)).toBeNull();
    await expect(screen.getByText(/conversation else/)).toBeInTheDocument();
  },
};

export const StopsASubagent: Story = {
  beforeEach: () => {
    gateway = mockThreads(
      [
        message(3, 'agent', '', {
          parts: [{ type: 'toolCall', id: 'spawn-1', name: 'spawn_subagent', input: '{}' }],
        }),
      ],
      [run('running')],
    );
    mocked(gateway.api.listSubagents).mockResolvedValue({ items: [subagent] });
  },
  play: async () => {
    const card = await screen.findByRole('region', { name: /^Subagent/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(within(card).getByRole('status')).toHaveTextContent('Stopped'));
    await expect(within(card).queryByRole('button', { name: 'Stop' })).toBeNull();
  },
};

const whereTo = message(3, 'agent', '', {
  parts: [
    { type: 'toolCall', id: 'where-1', name: 'use_machine', input: '{}' },
    {
      type: 'toolResult',
      id: 'where-1',
      isError: false,
      ms: null,
      text: JSON.stringify({
        asked: 'The answer is the person’s next message.',
        machines: [
          { id: 'gateway', name: 'The gateway', kind: 'cloud', os: 'linux', current: true },
          { id: 'mch_1', name: 'Ana’s laptop', kind: 'connected', os: 'macos', current: false },
        ],
      }),
    },
  ],
});

/** Told first where to work, and then that it was: the other way round it would begin elsewhere. */
export const AsksWhereToWork: Story = {
  beforeEach: () => {
    gateway = mockThreads([...talk, whereTo], [run('done')]);
  },
  play: async ({ args }) => {
    const form = await screen.findByRole('form', { name: 'Where to work' });
    await expect(screen.getByRole('status')).toHaveTextContent('Waiting for your answer');
    await userEvent.click(within(form).getByRole('button', { name: 'Ana’s laptop' }));
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalled());
    await expect(gateway.api.setThreadMachine).toHaveBeenCalledWith(
      args.gatewayUrl,
      THREAD,
      agent.id,
      'mch_1',
    );
    const told = mocked(gateway.api.setThreadMachine).mock.invocationCallOrder[0] ?? 0;
    const said = mocked(gateway.api.postMessage).mock.invocationCallOrder[0] ?? 0;
    await expect(told).toBeLessThan(said);
    await expect(await within(form).findByText('Answered')).toBeVisible();
    await expect(screen.queryByText('Work on Ana’s laptop.')).toBeNull();
  },
};

/** Where it could not be told, nothing is said to the agent, and the choice is still there. */
export const CannotWorkThere: Story = {
  beforeEach: () => {
    gateway = mockThreads([...talk, whereTo], [run('done')]);
    mocked(gateway.api.setThreadMachine).mockRejectedValue(new Error('that machine is gone'));
  },
  play: async () => {
    const form = await screen.findByRole('form', { name: 'Where to work' });
    await userEvent.click(within(form).getByRole('button', { name: 'The gateway' }));
    await expect(await screen.findByText('that machine is gone')).toBeInTheDocument();
    await expect(gateway.api.postMessage).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(form).getByRole('button', { name: 'The gateway' })).toBeEnabled(),
    );
  },
};

/** What it makes is a thing to open; changed again at once, it is still that one thing. */
export const MakesAnArtifact: Story = {
  beforeEach: () => {
    const part = (id: string, name: string, input: unknown, text: string) => [
      { type: 'toolCall' as const, id, name, input: JSON.stringify(input) },
      { type: 'toolResult' as const, id, text, isError: false, ms: 40 },
    ];
    gateway = mockThreads(
      [
        ...talk,
        message(3, 'agent', '', {
          parts: [
            ...part(
              'a',
              'create_artifact',
              { kind: 'html', title: 'Page' },
              'made the artifact `art-1` "Page" (version 1)',
            ),
            ...part(
              'b',
              'update_artifact',
              { id: 'art-1', edits: [] },
              'changed the artifact `art-1`: it is now version 2',
            ),
          ],
        }),
      ],
      [run('done')],
    );
    mockArtifacts([artifact({ kind: 'html', title: 'Page', version: 2 })]);
  },
  play: async ({ args }) => {
    const card = await screen.findByRole('button', { name: /Page, version 2/ });
    await userEvent.click(card);
    await expect(args.onOpenArtifact).toHaveBeenCalledWith('art-1');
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

/** What it is at is said from when it begins, and how it ended for a while. */
export const SaysWhatItIsAt: Story = {
  beforeEach: () => {
    gateway = mockThreads(talk, [run('running')]);
  },
  play: async () => {
    const status = await screen.findByRole('status');
    const at = (kind: ActivityKind) =>
      gateway.hear({
        type: 'agent.activity',
        agentId: agent.id,
        threadId: THREAD,
        kind,
        text: kind === 'doing' ? 'Analyzing EC2 costs' : null,
      });
    const says = (text: string) => waitFor(() => expect(status).toHaveTextContent(text));
    await says('Thinking…');
    at('retrying');
    await says('The provider is busy. Trying again…');
    at('answering');
    await says('Thinking…');
    // In its own words, also while it thinks of what to do next.
    at('doing');
    await says('Analyzing EC2 costs…');
    at('standard_speed');
    await says('Fast is not available now.');
    at('summarizing');
    await says('Summarizing the conversation…');
    at('summarized');
    await says('Conversation summarized');
    // One that was stopped half way does not end by itself.
    at('summarizing');
    await says('Summarizing the conversation…');
    gateway.hear({
      type: 'run.updated',
      ...run('stopped', { updatedAt: '2026-01-01T00:16:00.000Z' }),
    });
    await waitFor(() => expect(status).toBeEmptyDOMElement());
  },
};

/** What is said goes on under the composer, and the last of it can still be read over it. */
export const GoesUnderTheComposer: Story = {
  beforeEach: () => {
    const long = Array.from({ length: 14 }, (_, at) =>
      message(at + 1, at % 2 ? 'agent' : 'member', `Line ${at + 1}. ${'More of it. '.repeat(40)}`),
    );
    gateway = mockThreads(long, [run('done')]);
  },
  play: async () => {
    const log = await screen.findByRole('log');
    const box = await field();
    // At its end, nothing of it is out of focus.
    const veil = box.closest('form')?.closest('.absolute')?.firstElementChild as HTMLElement;
    await waitFor(() =>
      expect(log.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        veil.getBoundingClientRect().top + 0.5,
      ),
    );
    const scroller = log.parentElement?.parentElement as HTMLElement;
    const floor = box.closest('form')?.getBoundingClientRect().bottom ?? 0;
    await expect(scroller.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(floor);
    await expect(scroller.scrollTop + scroller.clientHeight).toBeGreaterThan(
      scroller.scrollHeight - 2,
    );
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
