import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor, within } from 'storybook/test';
import { ChannelsPage } from './ChannelsPage';
import exampleQr from './pairing.example.png?inline';

const agent = {
  id: 'mira',
  name: 'Mira',
  role: 'developer' as const,
  avatar: null,
  gatewayId: 'fixture',
  gatewayName: 'Test gateway',
};
const channel = {
  id: 'telegram-one',
  type: 'telegram',
  address: null,
  handle: '@example_bot',
  enabled: true,
  allowAllContacts: false,
  createdAt: '2026-12-15T12:00:00Z',
  webhookPath: null,
};

const meta = {
  title: 'Workspace/Channels',
  component: ChannelsPage,
  args: { agent },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ChannelsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ConnectTelegram: Story = {
  beforeEach() {
    const original = globalThis.fetch;
    let created = false;
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname !== '/gateways/fixture/v1/agents/mira/channels') return original(input, init);
      if (request.method === 'POST') {
        const { type, botToken, webhookBaseUrl } = await request.json();
        if (
          type !== 'telegram' ||
          botToken !== '12345:synthetic_bot_token' ||
          webhookBaseUrl !== 'https://example.invalid'
        )
          return Response.json({ error: 'Unexpected channel type.' }, { status: 400 });
        created = true;
        return Response.json({ channel }, { status: 201 });
      }
      const previous = {
        ...channel,
        id: 'old',
        type: 'email',
        handle: null,
        address: 'old@example.invalid',
      };
      return Response.json(created ? [previous, channel] : [previous]);
    };
    return () => {
      globalThis.fetch = original;
    };
  },
  async play({ canvas, userEvent }) {
    const button = canvas.getByRole('button', { name: 'Connect Telegram' });
    await waitFor(() => expect(button).toBeEnabled());
    await expect(
      canvas.queryByRole('button', { name: /old@example.invalid/ }),
    ).not.toBeInTheDocument();
    await userEvent.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Connect Telegram' });
    const connect = within(dialog);
    await userEvent.type(connect.getByLabelText('Bot token'), '12345:synthetic_bot_token');
    await userEvent.type(connect.getByLabelText('Public webhook URL'), 'https://example.invalid');
    await userEvent.click(connect.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await expect(await canvas.findByRole('switch', { name: 'Enabled' })).toBeChecked();
    await userEvent.click(canvas.getByRole('button', { name: 'Channels' }));
    await expect(await canvas.findByRole('button', { name: /^@example_bot/ })).toBeVisible();
  },
};

export const PairWhatsApp: Story = {
  beforeEach() {
    const original = globalThis.fetch;
    const base = '/gateways/fixture/v1/agents/mira/channels';
    let restarted = false;
    const device = { ...channel, id: 'device', type: 'whatsapp', handle: null };
    let created = false;
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === base && request.method === 'POST') {
        const { type } = await request.json();
        if (type !== 'whatsapp') return new Response(null, { status: 400 });
        created = true;
        return Response.json({ channel: device }, { status: 201 });
      }
      if (pathname === base) return Response.json(created ? [device] : []);
      if (pathname === `${base}/device/connection`) {
        if (request.method === 'POST') restarted = true;
        return Response.json(
          restarted
            ? {
                status: 'qr',
                accountId: null,
                error: null,
                qr: exampleQr,
              }
            : { status: 'error', accountId: null, error: 'Client rejected (405).', qr: null },
        );
      }
      return original(input, init);
    };
    return () => {
      globalThis.fetch = original;
    };
  },
  async play({ canvas, userEvent }) {
    const button = canvas.getByRole('button', { name: 'Connect WhatsApp' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    const pairing = within(await canvas.findByRole('region', { name: 'WhatsApp pairing' }));
    await pairing.findByRole('alert');
    await userEvent.click(pairing.getByRole('button', { name: 'Reconnect' }));
    await pairing.findByRole('img');
    await userEvent.click(canvas.getByRole('button', { name: 'Channels' }));
    const card = within(await canvas.findByRole('article', { name: 'WhatsApp' }));
    await userEvent.click(await card.findByRole('button', { name: /^WhatsApp/ }));
    await canvas.findByRole('img', { name: 'WhatsApp pairing QR code' });
  },
};

export const StopWhatsApp: Story = {
  beforeEach() {
    const original = globalThis.fetch;
    const base = '/gateways/fixture/v1/agents/mira/channels';
    const device = { ...channel, id: 'paired', type: 'whatsapp', handle: null };
    let linked = true;
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === base) return Response.json([device]);
      if (pathname === `${base}/paired/connection`) {
        if (request.method === 'DELETE') linked = false;
        return Response.json({
          status: linked ? 'connected' : 'disconnected',
          accountId: linked ? '15005550100@s.whatsapp.net' : null,
          qr: null,
          error: null,
        });
      }
      return original(input, init);
    };
    return () => {
      globalThis.fetch = original;
    };
  },
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: /^WhatsApp/ }));
    const pairing = within(await canvas.findByRole('region', { name: 'WhatsApp pairing' }));
    await pairing.findByText('+15005550100');
    const actions = canvas.getByRole('button', { name: 'Channel actions' });
    await userEvent.click(actions);
    const menu = await screen.findByRole('menu');
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop connection' }));
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    await expect(await pairing.findByRole('button', { name: 'Connect' })).toBeEnabled();
    await userEvent.click(actions);
    await userEvent.click(await screen.findByRole('menuitem', { name: /Disconnect channel/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await expect(pairing.getByRole('button', { name: 'Connect' })).toBeEnabled();
  },
};
