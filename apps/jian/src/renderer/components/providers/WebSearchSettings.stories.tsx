import type { GetWebSearchResponse } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import { WebSearchSettings } from './WebSearchSettings';

const meta = {
  title: 'Components/Web Search Settings',
  component: WebSearchSettings,
  args: { gatewayId: 'search-fixture' },
} satisfies Meta<typeof WebSearchSettings>;

export default meta;

export const IndependentConnections: StoryObj<typeof meta> = {
  beforeEach: () => {
    const fetch = window.fetch;
    const providers = new Set<GetWebSearchResponse['providers'][number]>(['tavily']);
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const pathname = new URL(request.url).pathname;
      const root = '/gateways/search-fixture/v1/web-search';
      if (pathname === root && request.method === 'PUT') {
        const connection = await request.json();
        expect(connection).toEqual({ provider: 'brave', apiKey: 'fixture-brave-key' });
        providers.add('brave');
      } else if (pathname === `${root}/tavily` && request.method === 'DELETE') {
        providers.delete('tavily');
      } else if (pathname !== root || request.method !== 'GET') {
        return fetch(input, init);
      }
      return Response.json({ providers: [...providers] } satisfies GetWebSearchResponse);
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ canvas }) => {
    const tavily = within(canvas.getByRole('article', { name: 'Tavily' }));
    const brave = within(canvas.getByRole('article', { name: 'Brave Search' }));
    await expect(await tavily.findByText('Configured')).toBeVisible();
    await userEvent.click(brave.getByRole('button', { name: 'Connect Brave Search' }));
    const connectPopup = await screen.findByRole('dialog', { name: 'Connect Brave Search' });
    const connect = within(connectPopup);
    const key = connect.getByLabelText('API key');
    await expect(key).toHaveAttribute('type', 'password');
    await userEvent.type(key, 'fixture-brave-key');
    await userEvent.click(connect.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(connectPopup).toHaveAttribute('data-ending-style'));
    await expect(key).toBeInTheDocument();
    await waitFor(() => expect(connectPopup).not.toBeInTheDocument());
    await expect(await brave.findByText('Configured')).toBeVisible();
    await expect(tavily.getByText('Configured')).toBeVisible();

    await userEvent.pointer({ keys: '[MouseRight]', target: tavily.getByText('Configured') });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect…' }));
    const disconnect = within(await screen.findByRole('dialog', { name: 'Disconnect Tavily?' }));
    await userEvent.click(disconnect.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(tavily.queryByText('Configured')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.pointer({ keys: '[MouseRight]', target: brave.getByText('Configured') });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect…' }));
    const reconnect = await screen.findByRole('dialog', { name: 'Reconnect Brave Search' });
    await waitFor(() => expect(reconnect).toBeVisible());
  },
};
