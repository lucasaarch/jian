import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fireEvent, fn, screen, waitFor, within } from 'storybook/test';
import { Shell } from '../shell/Shell';
import { ContactHistory } from './ContactHistory';
import { ContactsPage } from './ContactsPage';

const agent = {
  id: 'mira',
  name: 'Mira',
  avatar: null,
  gatewayId: 'fixture',
  gatewayName: 'Test gateway',
};
const pending = {
  id: 'contact-one',
  channelId: 'telegram-one',
  scope: 'direct',
  address: '1020304',
  personId: null as string | null,
  title: 'Jordan',
  status: 'pending',
  aiEnabled: false,
  isOwner: false,
  conversationId: 'contact-thread',
  createdAt: '2026-12-15T12:00:00Z',
};

const meta = {
  title: 'Workspace/Contacts',
  component: ContactsPage,
  args: { agent, onOpenConversation: fn() },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ContactsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

function mockContacts(empty = false, multiple = false) {
  const original = globalThis.fetch;
  let contact = pending;
  const defaultModel = { provider: 'openai', accountId: 'contact-provider', modelId: 'garden' };
  let channelModel: unknown;
  let second = {
    ...pending,
    id: 'contact-two',
    channelId: 'whatsapp-one',
    title: 'Jordan Dale',
    status: 'approved',
    aiEnabled: true,
    conversationId: null,
    address: '15005550100@s.whatsapp.net',
  };
  const blocked = {
    ...second,
    id: 'contact-three',
    address: '12345@lid',
    title: 'Alex',
    status: 'blocked',
  };
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === '/gateways/fixture/v1/agents/mira/channels') {
      return Response.json([
        { id: 'telegram-one', type: 'telegram', handle: 'Example bot' },
        { id: 'whatsapp-one', type: 'whatsapp', address: '15005550101@s.whatsapp.net' },
      ]);
    }
    if (pathname === '/gateways/fixture/v1/agents/mira/contacts') {
      return Response.json(empty ? [] : multiple ? [blocked, second, contact] : [contact]);
    }
    if (pathname.endsWith('/avatar')) return Response.json({ avatar: null, pending: false });
    if (
      pathname === '/gateways/fixture/v1/agents/mira/contacts/contact-one' &&
      request.method === 'PATCH'
    ) {
      const changes = await request.json();
      if ('linkTo' in changes) {
        if (changes.linkTo !== second.id && changes.linkTo !== null)
          return Response.json({}, { status: 400 });
        const personId = changes.linkTo ? 'same-person' : null;
        contact = { ...contact, personId };
        second = { ...second, personId };
      } else contact = { ...contact, ...changes };
      return Response.json(contact);
    }
    if (pathname.endsWith('/v1/providers'))
      return Response.json([
        { id: defaultModel.accountId, active: true, label: 'Example', provider: 'openai' },
      ]);
    if (pathname.endsWith('/v1/llm/models'))
      return Response.json([
        { id: 'garden', displayName: 'Garden' },
        { id: 'forest', displayName: 'Forest', reasoningEfforts: ['low', 'high'], fast: true },
      ]);
    if (pathname.endsWith('/agents/mira/defaults'))
      return Response.json({ effective: { conversationModel: defaultModel } });
    if (pathname.endsWith('/contact-thread/control')) {
      if (request.method === 'POST') {
        const body = await request.json();
        if (body.action === 'channel-model') channelModel = body.model;
      }
      return Response.json({
        channelModel,
        objective: null,
        workers: [],
        steering: [],
        requests: [],
        runId: null,
        protection: 'auto',
      });
    }
    if (pathname === '/gateways/fixture/v1/llm/agents/mira/conversations/contact-thread') {
      return Response.json([
        {
          id: 'message-one',
          role: 'user',
          content: 'Please review my draft.',
          createdAt: pending.createdAt,
        },
        {
          id: 'call',
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              toolCallId: 'lookup',
              toolName: 'memory_search',
              input: { query: 'draft' },
            },
          ],
          createdAt: pending.createdAt,
        },
        {
          id: 'result',
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolName: 'memory_search',
              toolCallId: 'lookup',
              output: { matches: [] },
            },
          ],
          createdAt: pending.createdAt,
        },
        {
          id: 'reply',
          role: 'assistant',
          content: 'Ready for review.',
          createdAt: '2026-12-15T12:00:04Z',
        },
      ]);
    }
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

export const Empty: Story = {
  beforeEach: () => mockContacts(true),
};

export const ClearFilters: Story = {
  beforeEach: () => mockContacts(),
  async play({ canvas, userEvent }) {
    const contact = await canvas.findByRole('region', { name: 'Jordan' });
    const search = canvas.getByRole('searchbox');
    await userEvent.type(search, 'Sam');
    for (const [filter, choice] of [
      ['Channel type', 'WhatsApp'],
      ['Contact status', 'Blocked'],
    ] as const) {
      await userEvent.click(canvas.getByRole('combobox', { name: new RegExp(filter) }));
      const options = await screen.findByRole('listbox', { name: filter });
      await userEvent.click(within(options).getByRole('option', { name: choice }));
      await waitFor(() => expect(options).not.toBeInTheDocument());
    }
    await expect(contact).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(search).toHaveValue('');
    await expect(await canvas.findByRole('region', { name: 'Jordan' })).toBeVisible();
  },
};

export const ApproveAndRead: Story = {
  render: function History() {
    const [id, open] = useState<string>();
    return id ? (
      <div className="h-dvh">
        <Shell>
          <ContactHistory
            agent={agent}
            gatewayId={agent.gatewayId}
            channel="telegram"
            title="Jordan"
            conversationId={id}
            composerFocus={1}
          />
        </Shell>
      </div>
    ) : (
      <ContactsPage agent={agent} onOpenConversation={open} />
    );
  },
  beforeEach: () => mockContacts(),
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
    const owner = await contact.findByRole('button', { name: 'Owner · Jordan' });
    await userEvent.click(owner);
    await waitFor(() => expect(owner).toHaveAttribute('aria-pressed', 'true'));
    await userEvent.click(aiReplies);
    await waitFor(() => expect(aiReplies).toBeChecked());
    await userEvent.click(contact.getByRole('button', { name: 'View conversation' }));
    await userEvent.click(await canvas.findByRole('button', { name: /^Model settings: Garden/ }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Model: Garden' }));
    const models = await screen.findByRole('listbox', { name: 'Model' });
    await userEvent.click(within(models).getByRole('option', { name: /Forest/ }));
    await waitFor(() => expect(models).not.toBeInTheDocument());
    const effort = await screen.findByRole('slider', { name: 'Reasoning effort' });
    await waitFor(() => expect(effort).toBeEnabled());
    fireEvent.input(effort, { target: { value: effort.getAttribute('max') } });
    const fast = await screen.findByRole('button', { name: 'Fast mode' });
    await waitFor(() => expect(fast).toBeEnabled());
    await userEvent.click(fast);
    await waitFor(() => expect(fast).toHaveAttribute('aria-pressed', 'true'));
    await expect(effort).toHaveAttribute('aria-valuetext', 'High');
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Model, effort and speed' })).toBeNull(),
    );
    const log = within(await canvas.findByRole('log', { name: 'Conversation' }));
    await expect(await log.findByText('Please review my draft.')).toBeInTheDocument();
    await userEvent.click(await log.findByRole('button', { name: /Worked for/ }));
    const activity = within(await log.findByRole('region', { name: 'Turn activity' }));
    await userEvent.click(await activity.findByRole('button', { expanded: false }));
    await expect(await activity.findByText(/"matches"/)).toBeInTheDocument();
    await expect(
      canvas.queryByRole('region', { name: 'Conversation composer' }),
    ).not.toBeInTheDocument();
  },
};

export const LinkAcrossChannels: Story = {
  beforeEach: () => mockContacts(false, true),
  async play({ canvas, userEvent }) {
    const jordan = await canvas.findByRole('region', { name: 'Jordan' });
    const whatsapp = canvas.getByRole('region', { name: 'Jordan Dale' });
    const alex = canvas.getByRole('region', { name: 'Alex' });
    const cards = canvas.getAllByRole('region').filter((el) => el.hasAttribute('aria-label'));
    await expect(cards.indexOf(jordan)).toBeLessThan(cards.indexOf(whatsapp));
    await expect(cards.indexOf(whatsapp)).toBeLessThan(cards.indexOf(alex));
    await userEvent.click(within(jordan).getByRole('button', { name: 'Link contact' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Link contact' }));
    await userEvent.click(dialog.getByRole('combobox'));
    const list = await screen.findByRole('listbox');
    await userEvent.click(within(list).getByRole('option', { name: /Jordan Dale/ }));
    await waitFor(() => expect(list).not.toBeInTheDocument());
    await userEvent.click(dialog.getByRole('button', { name: 'Link contact' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await expect(
      await within(whatsapp).findByRole('button', { name: 'Jordan on Telegram' }),
    ).toBeVisible();
    await expect(within(whatsapp).getByRole('switch')).toBeChecked();
    await expect(within(jordan).getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(within(jordan).getByRole('button', { name: 'Jordan Dale on WhatsApp' }));
    const linked = within(await screen.findByRole('dialog'));
    await userEvent.click(linked.getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await expect(
      await within(whatsapp).findByRole('button', { name: 'Link contact' }),
    ).toBeEnabled();
  },
};
