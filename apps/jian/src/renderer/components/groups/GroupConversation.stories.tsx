import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor, within } from 'storybook/test';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { GroupConversation } from './GroupConversation';

const group = {
  id: 'draft-review',
  name: 'Draft review',
  agentIds: ['mira', 'violet'],
  updatedAt: '2026-12-15T12:00:00Z',
};
const agents: WorkspaceAgent[] = [
  {
    id: 'mira',
    name: 'Mira',
    avatar: null,
    role: 'developer',
    gatewayId: 'fixture',
    gatewayName: 'Test gateway',
  },
  {
    id: 'violet',
    name: 'Violet',
    avatar: null,
    role: 'developer',
    gatewayId: 'fixture',
    gatewayName: 'Test gateway',
  },
];

const meta = {
  title: 'Workspace/Group Conversation',
  component: GroupConversation,
  args: { gatewayId: 'fixture', groupId: group.id, agents, onBack() {} },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof GroupConversation>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChooseResponders: Story = {
  beforeEach: () => {
    const original = globalThis.fetch;
    let result: {
      group: typeof group;
      messages: { id: string; agentId: string; text: string; createdAt: string; status: string }[];
    } = {
      group,
      messages: [],
    };
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === `/gateways/fixture/v1/groups/${group.id}`) return Response.json(result);
      if (pathname === `/gateways/fixture/v1/groups/${group.id}/messages`) {
        const { agentIds, text } = await request.json();
        if (
          agentIds?.[0] !== 'violet' ||
          agentIds.length !== 1 ||
          text !== 'Review the closing paragraph.'
        ) {
          return Response.json({ error: 'Unexpected participants or request.' }, { status: 400 });
        }
        result = {
          group,
          messages: [
            {
              id: 'one',
              agentId: 'violet',
              text: 'I will review the closing paragraph.',
              createdAt: group.updatedAt,
              status: 'complete',
            },
          ],
        };
        return Response.json(result);
      }
      return original(input, init);
    };
    return () => {
      globalThis.fetch = original;
    };
  },
  async play({ canvas, userEvent }) {
    const composer = within(
      await canvas.findByRole('textbox', { name: 'Message Draft review' }).then((field) => {
        const form = field.closest('form');
        if (!form) throw new Error('Composer form unavailable.');
        return form;
      }),
    );
    await userEvent.click(composer.getByRole('combobox', { name: /Responding agents/ }));
    const choices = await screen.findByRole('listbox', { name: 'Responding agents' });
    await userEvent.click(within(choices).getByRole('option', { name: 'Violet' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(choices).not.toBeInTheDocument());
    await userEvent.type(
      composer.getByRole('textbox', { name: 'Message Draft review' }),
      'Review the closing paragraph.',
    );
    await userEvent.click(composer.getByRole('button', { name: 'Send message' }));
    const log = within(canvas.getByRole('log', { name: 'Group conversation' }));
    await expect(await log.findByText('I will review the closing paragraph.')).toBeVisible();
    await expect(composer.getByRole('textbox', { name: 'Message Draft review' })).toHaveValue('');
  },
};
