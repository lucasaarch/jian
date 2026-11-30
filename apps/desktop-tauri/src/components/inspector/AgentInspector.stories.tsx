import type { AgentSummary, SubagentView, ThreadSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { useLiveThreads } from '../../hooks/useThreads';
import { listChannelAccounts } from '../../platform/gatewayApi';
import { useShellStore } from '../../stores/shellStore';
import { message, mockThreads, run, THREAD } from '../../storybook/threads';
import { Shell } from '../shell/Shell';
import { Inspector } from '../shell/slots';
import { AgentInspector } from './AgentInspector';

const agent: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  role: 'developer',
  instructions: 'Answer in Portuguese.\nPrefer small changes.',
  viewers: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const subagent: SubagentView = {
  threadId: 'child',
  parentThreadId: THREAD,
  parentRunId: 'run-1',
  parentCallId: 'spawn-1',
  runId: 'run-2',
  agentId: agent.id,
  brief: 'Read the changelog\n\nAll of it.',
  depth: 1,
  wait: false,
  tier: 'light',
  state: 'running',
  report: null,
  createdAt: '2026-01-01T00:00:00Z',
  finishedAt: null,
};

const work = (id: string, extra: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  seq: 10,
  kind: 'dm',
  title: `Work ${id}`,
  createdBy: 'owner',
  origin: null,
  createdAt: '2026-01-01T12:00:00Z',
  lastMessageAt: null,
  parentThreadId: null,
  participants: [{ kind: 'agent', id: agent.id, label: null, joinedAt: '2026-01-01T00:00:00Z' }],
  ...extra,
});

const totals = {
  calls: 24,
  input: 40_000,
  output: 14_200,
  cacheRead: 900_000,
  cacheWrite: 60_000,
  costMicrousd: 1_234_000,
  unpricedCalls: 0,
};
const fill = (used: number) => ({
  latest: { used, cached: 40_000, limit: 160_000, model: 'claude-opus-next', at: '' },
  totals,
});

// Each story its own gateway: what one left in the cache is not the next one's.
let gateways = 0;
let gateway: ReturnType<typeof mockThreads>;

function Live(props: Parameters<typeof AgentInspector>[0]) {
  useLiveThreads(props.gatewayUrl);
  return (
    <div className="h-dvh bg-canvas text-ink">
      <Shell entering={false}>
        <Inspector>
          <AgentInspector {...props} />
        </Inspector>
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Components/Inspector/Agent Inspector',
  component: AgentInspector,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: '', agent, onOpenThread: fn() },
  render: (args) => <Live {...args} />,
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://inspector-${gateways}.test`;
    useShellStore.setState({
      inspectorOpen: true,
      inspectorTab: 'now',
      sidebarWidth: null,
      inspectorWidth: 380,
    });
    gateway = mockThreads();
    mocked(gateway.api.readContext).mockResolvedValue(fill(61_200));
    mocked(gateway.api.listSubagents).mockResolvedValue({ items: [subagent] });
    mocked(gateway.api.listCurrentRuns).mockResolvedValue({ items: [run('running')] });
  },
} satisfies Meta<typeof AgentInspector>;

export default meta;
type Story = StoryObj<typeof meta>;

/** It follows the conversation: each step of the agent is a call, which may have filled it more. */
export const Conversation: Story = {
  play: async ({ args }) => {
    await expect(await screen.findByText('38%')).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Summarize now' })).toBeDisabled(),
    );
    await userEvent.click(await screen.findByRole('button', { name: /Read the changelog/ }));
    await expect(args.onOpenThread).toHaveBeenCalledWith('child');

    mocked(gateway.api.readContext).mockResolvedValue(fill(80_000));
    gateway.hear({
      type: 'message.created',
      ...message(3, 'agent', 'Done.', { author: { kind: 'agent', id: agent.id, label: null } }),
    });
    await expect(await screen.findByText('50%')).toBeVisible();
    gateway.hear({ type: 'run.updated', ...run('done', { updatedAt: '2026-01-02T00:00:00Z' }) });
    const summarize = screen.getByRole('button', { name: 'Summarize now' });
    await waitFor(() => expect(summarize).toBeEnabled());
    await userEvent.click(summarize);
    await waitFor(() =>
      expect(gateway.api.compactThread).toHaveBeenCalledWith(args.gatewayUrl, THREAD, agent.id),
    );
  },
};

/** An objective set here or by the agent itself is the same one. */
export const Objectives: Story = {
  play: async () => {
    const objective = {
      threadId: THREAD,
      agentId: agent.id,
      text: 'Ship it',
      state: 'open' as const,
      note: null,
      idleRuns: 0,
      setBy: null,
      updatedAt: '2026-01-01T00:00:00Z',
    };
    mocked(gateway.api.setObjective).mockResolvedValue(objective);
    await userEvent.click(await screen.findByRole('button', { name: 'Set' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Objective' }), 'Ship it');
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await expect(await screen.findByText('Going on until it is met')).toBeVisible();
    gateway.hear({
      type: 'objective.updated',
      ...objective,
      state: 'blocked',
      note: 'No access to the server.',
    });
    await expect(await screen.findByText(/No access to the server/)).toBeVisible();
  },
};

export const Agent: Story = {
  beforeEach: () => {
    mocked(gateway.api.listThreads).mockResolvedValue({
      items: [
        work('b', { seq: 12 }),
        work('a'),
        work('of a subagent', { parentThreadId: THREAD }),
        work('a group', { kind: 'group' }),
        work(THREAD, { seq: 1 }),
      ],
      nextCursor: null,
    });
    const schedule = {
      id: 's1',
      name: 'Morning summary',
      instruction: 'Sum up the night.',
      at: null,
      cron: '0 9 * * *',
      timeZone: 'UTC',
      enabled: true,
      nextRunAt: '2026-01-05T09:00:00Z',
      lastRunAt: null,
      lastError: null,
      thread: null,
      createdAt: '2026-01-01T00:00:00Z',
    };
    mocked(gateway.api.listSchedules).mockResolvedValue({
      items: [
        schedule,
        { ...schedule, id: 's2', name: 'Weekly review', enabled: false },
        { ...schedule, id: 's3', name: 'Backup check', lastError: 'the run was stopped' },
      ],
      nextCursor: null,
    });
    mocked(listChannelAccounts).mockResolvedValue([
      {
        id: 'c1',
        agentId: agent.id,
        provider: 'whatsapp',
        status: 'logged_out',
        providerAddress: '+1 555 0100',
        ownerAddress: null,
      },
    ]);
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Agent' }));
    await expect(await screen.findByText('Developer')).toBeVisible();
    await expect(await screen.findByText(/Prefer small changes/)).toBeVisible();
    await expect(await screen.findByText(/^Next Jan 5/)).toBeVisible();
    await expect(screen.getByText('the run was stopped')).toBeVisible();
    await expect(await screen.findByText('Signed out, +1 555 0100')).toBeVisible();
    const works = await screen.findByRole('region', { name: 'Other conversations' });
    const names = within(works)
      .getAllByRole('button')
      .map((row) => row.firstElementChild?.firstElementChild?.textContent);
    await expect(names).toEqual(['Work b', 'Work a']);
    await userEvent.click(within(works).getByRole('button', { name: /Work a/ }));
    await expect(args.onOpenThread).toHaveBeenCalledWith('a');
  },
};

/** A build with no channels has no route for them, and then there is nothing to say of them. */
export const NothingToShow: Story = {
  args: { agent: { ...agent, description: '', instructions: null, role: null, canManage: false } },
  beforeEach: () => {
    useShellStore.setState({ inspectorTab: 'about' });
    mocked(listChannelAccounts).mockRejectedValue(new Error('not found'));
  },
  play: async () => {
    await expect(await screen.findByText('None yet.')).toBeVisible();
    await expect(await screen.findByText('None. Ask it to do something later.')).toBeVisible();
    await expect(screen.queryByText('Channels')).toBeNull();
    await expect(screen.queryByText('Other conversations')).toBeNull();
    await expect(screen.queryByRole('combobox')).toBeNull();
  },
};
