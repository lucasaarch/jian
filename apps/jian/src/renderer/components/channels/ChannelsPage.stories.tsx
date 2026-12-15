import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor, within } from 'storybook/test';
import { ChannelsPage } from './ChannelsPage';

const agent = {
  id: 'mira',
  name: 'Mira',
  role: 'developer' as const,
  avatar: null,
  gatewayId: 'fixture',
  gatewayName: 'Test gateway',
};
const channel = {
  id: 'api-one',
  type: 'api',
  address: null,
  handle: null,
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

export const ConnectApi: Story = {
  beforeEach() {
    const original = globalThis.fetch;
    let created = false;
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname !== '/gateways/fixture/v1/agents/mira/channels') return original(input, init);
      if (request.method === 'POST') {
        const { type } = await request.json();
        if (type !== 'api')
          return Response.json({ error: 'Unexpected channel type.' }, { status: 400 });
        created = true;
        return Response.json({ channel, token: 'synthetic-api-token' }, { status: 201 });
      }
      return Response.json(created ? [channel] : []);
    };
    return () => {
      globalThis.fetch = original;
    };
  },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect channel' }));
    const connect = within(await screen.findByRole('dialog', { name: 'Connect channel' }));
    await userEvent.click(connect.getByRole('combobox', { name: 'Channel type: Telegram' }));
    const types = await screen.findByRole('listbox', { name: 'Channel type' });
    await userEvent.click(within(types).getByRole('option', { name: 'API' }));
    await waitFor(() => expect(types).not.toBeInTheDocument());
    await userEvent.click(connect.getByRole('button', { name: 'Connect channel' }));
    const token = await screen.findByRole('dialog', { name: 'API token' });
    await expect(within(token).getByRole('textbox', { name: 'API token' })).toHaveValue(
      'synthetic-api-token',
    );
    await userEvent.click(within(token).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(token).not.toBeInTheDocument());
    await expect(await canvas.findByRole('switch', { name: 'Enabled' })).toBeChecked();
    await userEvent.click(canvas.getByRole('button', { name: 'Channels' }));
    await expect(await canvas.findByRole('button', { name: /^API/ })).toBeVisible();
    await expect(screen.queryByRole('textbox', { name: 'API token' })).not.toBeInTheDocument();
  },
};
