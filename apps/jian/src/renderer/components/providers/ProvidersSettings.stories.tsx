import type { GetWebSearchResponse, ListProvidersResponse } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test';
import { ProvidersSettings } from './ProvidersSettings';

const meta = {
  title: 'Components/Providers Settings',
  component: ProvidersSettings,
  args: {
    gateways: [
      { id: 'fixture-local', name: 'This device', kind: 'local' },
      { id: 'fixture-studio', name: 'Studio', kind: 'remote' },
    ],
  },
} satisfies Meta<typeof ProvidersSettings>;

export default meta;

export const ProvidersByGateway: StoryObj<typeof meta> = {
  beforeEach: () => {
    const fetch = window.fetch;
    let label = 'OpenAI account';
    let connected = true;
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      const match = /^\/gateways\/fixture-(local|studio)\/v1\/(providers|web-search)(.*)$/.exec(
        path,
      );
      if (!match) return fetch(input, init);
      const local = match[1] === 'local';
      if (match[2] === 'web-search') {
        return Response.json({
          providers: local ? ['tavily'] : ['brave'],
        } satisfies GetWebSearchResponse);
      }

      const account: ListProvidersResponse[number] = {
        id: local ? 'claude-account' : 'codex-account',
        provider: local ? 'anthropic' : 'openai',
        mode: 'api',
        credentialKind: 'api-key',
        baseUrl: null,
        label: local ? 'Claude account' : label,
        active: true,
        createdAt: '2026-12-01T00:00:00.000Z',
      };
      if (!local && match[3] === '/codex-account' && request.method === 'PATCH') {
        const body = await request.json();
        label = body.label;
        return Response.json({ ...account, label });
      }
      if (!local && match[3] === '/codex-account/reconnect' && request.method === 'POST') {
        expect(await request.json()).toEqual({ credential: 'fixture-replacement-key' });
        return Response.json(account);
      }
      if (!local && match[3] === '/codex-account' && request.method === 'DELETE') {
        connected = false;
        return new Response(null, { status: 204 });
      }
      return Response.json(local || connected ? [account] : []);
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ canvas }) => {
    const ai = within(canvas.getByRole('region', { name: 'AI Providers' }));
    const tools = within(canvas.getByRole('region', { name: 'Tool Providers' }));
    const search = within(tools.getByRole('region', { name: 'Search' }));
    const images = within(tools.getByRole('region', { name: 'Image Generation' }));
    await expect(await ai.findByText('Claude account')).toBeVisible();
    await expect(images.getByRole('article', { name: 'Replicate' })).toBeVisible();
    await expect(ai.queryByRole('article', { name: 'Replicate' })).not.toBeInTheDocument();
    const tavily = within(search.getByRole('article', { name: 'Tavily' }));
    await expect(await tavily.findByText('Configured')).toBeVisible();

    await userEvent.click(canvas.getByRole('combobox', { name: 'Gateway: This device' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Studio' }));

    const studioAi = within(canvas.getByRole('region', { name: 'AI Providers' }));
    const studioTools = within(canvas.getByRole('region', { name: 'Tool Providers' }));
    const openai = within(studioAi.getByRole('article', { name: 'OpenAI / Codex' }));
    const studioSearch = within(studioTools.getByRole('region', { name: 'Search' }));
    const brave = within(studioSearch.getByRole('article', { name: 'Brave Search' }));
    await expect(await brave.findByText('Configured')).toBeVisible();
    await expect(await openai.findByText('API key · Active')).toBeVisible();

    const actions = openai.getByRole('button', { name: 'Actions for OpenAI account' });
    await expect(actions).not.toBeVisible();
    fireEvent.click(actions);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const renamePopup = await screen.findByRole('dialog', { name: 'Rename account' });
    const rename = within(renamePopup);
    const accountName = rename.getByLabelText('Account name');
    await userEvent.clear(accountName);
    await userEvent.type(accountName, 'Work account');
    await userEvent.click(rename.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(renamePopup).toHaveAttribute('data-ending-style'));
    await expect(accountName).toBeInTheDocument();
    await waitFor(() => expect(renamePopup).not.toBeInTheDocument());
    const workAccount = await openai.findByText('Work account');

    await userEvent.pointer({ keys: '[MouseRight]', target: workAccount });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect…' }));
    const reconnect = within(await screen.findByRole('dialog', { name: 'Reconnect Work account' }));
    await userEvent.type(reconnect.getByLabelText('OpenAI API key'), 'fixture-replacement-key');
    await userEvent.click(reconnect.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const workActions = openai.getByRole('button', { name: 'Actions for Work account' });
    workActions.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect…' }));
    const disconnectPopup = await screen.findByRole('dialog', { name: 'Disconnect Work account?' });
    const disconnect = within(disconnectPopup);
    await userEvent.click(disconnect.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(openai.queryByText('Work account')).not.toBeInTheDocument());
    await waitFor(() => expect(disconnectPopup).not.toBeInTheDocument());
    await expect(brave.getByText('Configured')).toBeVisible();
  },
};
