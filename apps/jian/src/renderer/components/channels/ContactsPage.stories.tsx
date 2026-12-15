import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor, within } from 'storybook/test';
import { ContactsPage } from './ContactsPage';

const agent = {
  id: 'mira',
  name: 'Mira',
  role: 'developer' as const,
  avatar: null,
  gatewayId: 'fixture',
  gatewayName: 'Test gateway',
};
const pending = {
  id: 'contact-one',
  channelId: 'telegram-one',
  scope: 'direct',
  address: 'contact@example.invalid',
  title: 'Jordan',
  status: 'pending',
  aiEnabled: false,
  canApprove: false,
  conversationId: 'contact-thread',
  createdAt: '2026-12-15T12:00:00Z',
};

const meta = {
  title: 'Workspace/Contacts',
  component: ContactsPage,
  args: { agent },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ContactsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ApproveAndRead: Story = {
  beforeEach() {
    const original = globalThis.fetch;
    let contact = pending;
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/gateways/fixture/v1/agents/mira/channels') {
        return Response.json([{ id: 'telegram-one', type: 'telegram', handle: 'Example bot' }]);
      }
      if (pathname === '/gateways/fixture/v1/agents/mira/contacts') return Response.json([contact]);
      if (
        pathname === '/gateways/fixture/v1/agents/mira/contacts/contact-one' &&
        request.method === 'PATCH'
      ) {
        const changes = await request.json();
        contact = { ...contact, ...changes };
        return Response.json(contact);
      }
      if (pathname === '/gateways/fixture/v1/llm/agents/mira/conversations/contact-thread') {
        return Response.json([
          {
            id: 'message-one',
            role: 'user',
            content: 'Please review my draft.',
            createdAt: pending.createdAt,
          },
        ]);
      }
      return original(input, init);
    };
    return () => {
      globalThis.fetch = original;
    };
  },
  async play({ canvas, userEvent }) {
    const contact = within(await canvas.findByRole('region', { name: 'Jordan' }));
    const aiReplies = contact.getByRole('switch', { name: 'AI replies' });
    await expect(aiReplies).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(contact.getByRole('combobox', { name: 'Access for Jordan: Pending' }));
    const list = await screen.findByRole('listbox', { name: 'Access for Jordan' });
    await userEvent.click(within(list).getByRole('option', { name: 'Approved' }));
    await waitFor(() => expect(list).not.toBeInTheDocument());
    await expect(
      await contact.findByRole('combobox', { name: 'Access for Jordan: Approved' }),
    ).toBeEnabled();
    await userEvent.click(aiReplies);
    await waitFor(() => expect(aiReplies).toBeChecked());
    await userEvent.click(contact.getByRole('button', { name: 'View conversation' }));
    const log = within(await canvas.findByRole('log', { name: 'Contact conversation' }));
    await expect(await log.findByText('Please review my draft.')).toBeVisible();
    await expect(
      canvas.queryByRole('region', { name: 'Conversation composer' }),
    ).not.toBeInTheDocument();
  },
};
