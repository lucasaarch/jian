import type { SubagentView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { SubagentCard } from './SubagentCard';

const subagent: SubagentView = {
  threadId: 'child',
  parentThreadId: 'parent',
  parentRunId: 'run-1',
  parentCallId: 'call-1',
  runId: 'run-2',
  agentId: 'agent-1',
  brief: 'Find every place that reads the old setting\n\nLook in src only, and list the lines.',
  depth: 1,
  wait: true,
  tier: 'light',
  state: 'running',
  report: null,
  createdAt: '2026-01-01T00:00:00Z',
  finishedAt: null,
};

const meta = {
  title: 'Components/Chat/Subagent Card',
  component: SubagentCard,
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl min-w-80 p-6 text-ink sm:w-2xl">
        <Story />
      </div>
    ),
  ],
  args: {
    agent: {
      name: 'Mira',
      avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
    },
    subagent,
    onOpen: fn(),
    onStop: fn(),
  },
} satisfies Meta<typeof SubagentCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Stop' }));
    await expect(args.onStop).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'Open' }));
    await expect(args.onOpen).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'Brief and report' }));
    await waitFor(() => expect(canvas.getByText(/Look in src only/)).toBeVisible());
  },
};

export const Done: Story = {
  args: {
    subagent: {
      ...subagent,
      state: 'done',
      report: 'It is read in **two** places:\n\n- `src/a.rs`\n- `src/b.rs`',
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: 'Stop' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Brief and report' }));
    await waitFor(() => expect(canvas.getByText('src/b.rs')).toBeVisible());
  },
};

export const Failed: Story = {
  args: { subagent: { ...subagent, state: 'failed', report: 'the subagent failed: no quota' } },
};

export const Stopped: Story = { args: { subagent: { ...subagent, state: 'stopped' } } };
