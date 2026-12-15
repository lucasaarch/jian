import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor, within } from 'storybook/test';
import { useShellStore } from '../../stores/shellStore';
import { Shell } from '../shell/Shell';
import { Inspector, Sidebar } from '../shell/slots';
import { ConversationToolbar } from './ChatContextBar';
import { ConversationActivityPopover } from './ConversationActivityPopover';
import { ConversationControls } from './ConversationControls';
import { PendingConversationRequests } from './ConversationInterventions';

const meta = {
  title: 'Components/Conversation Interventions',
  component: ConversationActivityPopover,
  args: {
    control: {
      protection: 'auto',
      objective: null,
      runId: 'run-1',
      workers: [],
      steering: [],
      requests: [
        { id: 'question-1', kind: 'question', prompt: 'Which draft should I review?', options: [] },
        { id: 'approval-1', kind: 'approval', prompt: 'May I edit this draft?', options: [] },
      ],
    },
    pending: false,
    error: null,
    onUpdate: fn(async () => true),
  },
} satisfies Meta<typeof ConversationActivityPopover>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {
  args: { control: { ...meta.args.control, requests: [] } },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button')).not.toBeInTheDocument();
  },
};

export const QueuedMessage: Story = {
  args: {
    control: {
      ...meta.args.control,
      requests: [],
      steering: [{ id: 'message-1', text: 'Use the revised draft.' }],
    },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /queued message/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Queued messages' });
    await waitFor(() => expect(within(dialog).getByText('Use the revised draft.')).toBeVisible());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const Respond: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review 2 pending requests' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pending requests' });
    const popover = within(dialog);
    const question = within(popover.getByRole('region', { name: 'Question from the agent' }));
    const answer = question.getByRole('button', { name: 'Answer' });
    await expect(answer).toBeDisabled();
    await userEvent.type(
      question.getByRole('textbox', { name: 'Your answer' }),
      'The second draft.',
    );
    await userEvent.click(answer);
    await expect(args.onUpdate).toHaveBeenCalledWith({
      action: 'answer',
      id: 'question-1',
      answer: 'The second draft.',
    });

    const approval = within(popover.getByRole('region', { name: 'Approval requested' }));
    await userEvent.click(approval.getByRole('button', { name: 'Deny' }));
    await expect(args.onUpdate).toHaveBeenCalledWith({
      action: 'approve',
      id: 'approval-1',
      approved: false,
    });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const BesideInspector: Story = {
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    useShellStore.getState().set({
      sidebarOpen: true,
      sidebarWidth: 256,
      inspectorOpen: true,
      inspectorWidth: 300,
    });
  },
  render: (args) => (
    <div className="h-dvh w-[960px] max-w-full bg-canvas">
      <Shell>
        <Sidebar>Agents</Sidebar>
        <Inspector>Details</Inspector>
        <ConversationToolbar
          sources={{
            kind: 'repositories',
            repositories: ['sample-company/repository-with-a-long-name'],
          }}
        >
          <ConversationControls
            control={{
              ...meta.args.control,
              objective: { text: 'Review the draft', status: 'active', continuations: 0 },
              workers: [{ id: 'worker-1', brief: 'Check references', status: 'running' }],
            }}
            pending={false}
            onUpdate={args.onUpdate}
          />
          <ConversationActivityPopover {...args} />
        </ConversationToolbar>
      </Shell>
    </div>
  ),
  play: async ({ args, userEvent }) => {
    await screen.findByRole('complementary', { name: 'Inspector' });
    await userEvent.click(await screen.findByRole('button', { name: 'Objective: Paused' }));
    const objective = await screen.findByRole('dialog', { name: 'Objective' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(objective).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: /worker/i }));
    const workers = await screen.findByRole('dialog', { name: 'Workers' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(workers).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Review 2 pending requests' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pending requests' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await expect(args.onUpdate).toHaveBeenCalledWith({
      action: 'approve',
      id: 'approval-1',
      approved: true,
    });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const ApproveWithoutOpeningToolbar: Story = {
  args: {
    control: {
      ...meta.args.control,
      requests: meta.args.control.requests.filter(({ kind }) => kind === 'approval'),
      steering: [{ id: 'queued', text: 'Queued follow-up.' }],
    },
  },
  render: (args) => <PendingConversationRequests {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.queryByText('Queued follow-up.')).toBeNull();
    const approval = within(canvas.getByRole('region', { name: 'Approval requested' }));
    await userEvent.click(approval.getByRole('button', { name: 'Approve' }));
    await expect(args.onUpdate).toHaveBeenCalledWith({
      action: 'approve',
      id: 'approval-1',
      approved: true,
    });
  },
};
