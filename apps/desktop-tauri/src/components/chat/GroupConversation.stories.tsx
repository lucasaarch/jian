import type { AgentSummary, ThreadSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { useLiveThreads } from '../../hooks/useThreads';
import { defaultBot, encodeBot } from '../../lib/botAvatar';
import { message, mockThreads, THREAD } from '../../storybook/threads';
import { GroupConversation } from './GroupConversation';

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
const agents = [agent('agent-synthetic-1', 'Mira'), agent('agent-synthetic-2', 'Theo')];

const group: ThreadSummary = {
  id: THREAD,
  seq: 5,
  kind: 'group',
  title: 'Trip planning',
  createdBy: 'owner',
  origin: null,
  createdAt: '2026-01-01T00:00:00Z',
  lastMessageAt: null,
  parentThreadId: null,
  participants: agents.map(({ id }) => ({
    kind: 'agent',
    id,
    label: null,
    joinedAt: '2026-01-01T00:00:00Z',
  })),
};

let gateways = 0;
let gateway: ReturnType<typeof mockThreads>;

function Live(props: Parameters<typeof GroupConversation>[0]) {
  useLiveThreads(props.gatewayUrl);
  return (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <GroupConversation {...props} />
    </div>
  );
}

const meta = {
  title: 'Components/Chat/Group Conversation',
  component: GroupConversation,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: '', group, agents, onOpenArtifact: fn() },
  render: (args) => <Live {...args} />,
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://gateway-${gateways}.test`;
  },
} satisfies Meta<typeof GroupConversation>;

export default meta;
type Story = StoryObj<typeof meta>;

const box = () => screen.findByRole('textbox', { name: 'Message Trip planning' });
const send = async (text: string) => {
  await userEvent.type(await box(), text);
  await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
};
const theo = { kind: 'agent' as const, id: 'agent-synthetic-2', label: null };

/** Nobody named: it is the agent that spoke last who answers, and the message says so. */
export const AnswersTheOneThatSpokeLast: Story = {
  beforeEach: () => {
    gateway = mockThreads([
      message(1, 'member', '@Theo what is the weather in March?'),
      message(2, 'agent', 'Mild, with some rain.', { author: theo }),
    ]);
  },
  play: async () => {
    await expect(await screen.findByText('Mild, with some rain.')).toBeInTheDocument();
    await send('And in April?');
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalled());
    const [, , text, , runAgent] = mocked(gateway.api.postMessage).mock.calls[0];
    await expect([text, runAgent]).toEqual(['@Theo And in April?', 'agent-synthetic-2']);
  },
};

/** Before anyone spoke it is the first of the group. */
export const FirstOfTheGroup: Story = {
  beforeEach: () => {
    gateway = mockThreads();
  },
  play: async () => {
    await send('Where do we start?');
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalled());
    const [, , text, , runAgent] = mocked(gateway.api.postMessage).mock.calls[0];
    await expect([text, runAgent]).toEqual(['@Mira Where do we start?', 'agent-synthetic-1']);
  },
};

/** Each agent named answers: the first with the message, the others in a run of their own. */
export const EveryoneNamedAnswers: Story = {
  beforeEach: () => {
    gateway = mockThreads();
  },
  play: async () => {
    await send('@mira and @THEO, compare the two plans');
    await waitFor(() => expect(gateway.api.startRun).toHaveBeenCalled());
    const [, , text, , runAgent] = mocked(gateway.api.postMessage).mock.calls[0];
    await expect([text, runAgent]).toEqual([
      '@mira and @THEO, compare the two plans',
      'agent-synthetic-1',
    ]);
    await expect(mocked(gateway.api.startRun).mock.calls[0][2]).toBe('agent-synthetic-2');
    // Theo answers the owner's message (seq 90 in the mock), not whatever comes after it.
    await expect(mocked(gateway.api.startRun).mock.calls[0][3]).toBe(90);
  },
};

/** A name inside another name or an e-mail address is not a mention: it falls to the last speaker. */
export const OnlyAWholeNameIsAMention: Story = {
  beforeEach: () => {
    gateway = mockThreads([message(1, 'agent', 'Mild.', { author: theo })]);
  },
  play: async () => {
    await expect(await screen.findByText('Mild.')).toBeInTheDocument();
    await send('write to me@mira.test and ask @mirabel');
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalled());
    await expect(mocked(gateway.api.postMessage).mock.calls[0][4]).toBe('agent-synthetic-2');
  },
};

/** The message was for Theo; when the gateway gave no run, Theo is asked, not the first member. */
export const ARefusedRunIsAskedOfTheAddressed: Story = {
  beforeEach: () => {
    gateway = mockThreads();
    mocked(gateway.api.postMessage).mockImplementation(async (_url, _id, text, clientKey) => ({
      ...message(90, 'member', text, { clientKey }),
      run: null,
    }));
  },
  play: async () => {
    await send('@Theo hello');
    await waitFor(() => expect(gateway.api.startRun).toHaveBeenCalled());
    await expect(mocked(gateway.api.startRun).mock.calls[0].slice(2)).toEqual([
      'agent-synthetic-2',
      90,
    ]);
  },
};

/** A member's name in the strip puts it in the message. */
export const NamesAnAgentFromTheStrip: Story = {
  beforeEach: () => {
    gateway = mockThreads();
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Theo/ }));
    await expect(await box()).toHaveValue('@Theo ');
  },
};
