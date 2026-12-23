import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useProviders } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useActions } from '../../lib/workspace';
import { GatewayScope } from './gateway-scope';

function ProviderActions() {
  const { api } = useActions();
  const [provider] = useProviders();
  return (
    <button aria-label="Set search" type="button" onClick={() => void api.chooseWebSearch('brave')}>
      {provider?.name}
    </button>
  );
}

it('isolates Settings reads and writes from the chat and never falls back when the target goes offline', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const writes: string[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url);
    if (request.method !== 'GET') writes.push(url.href);
    return Response.json(
      request.method === 'GET' ? [{ name: url.hostname }] : { provider: 'brave', configured: true },
    );
  });
  const gateways = ['home', 'office', 'studio', 'archive'].map((id) => ({
    id,
    name: id,
    status: id === 'archive' ? 'Offline' : 'Connected',
    available: id !== 'archive',
    connection: { origin: `https://${id}.example`, credentials: 'omit' as const, headers: {} },
  }));
  const client = new QueryClient();
  client.setQueryData(keys.providers, [{ name: 'Home account' }]);
  const host = document.createElement('div');
  const root = createRoot(host);
  const show = async (chosen: string) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <GatewayScope
            gateways={gateways}
            active="home"
            chosen={chosen}
            choose={() => {}}
            page="providers"
          >
            <Suspense fallback="Loading">
              <ProviderActions />
            </Suspense>
          </GatewayScope>
        </QueryClientProvider>,
      ),
    );
  };
  try {
    for (const id of ['office', 'studio']) {
      await show(id);
      await vi.waitFor(() => expect(host.textContent).toContain(`${id}.example`));
      await act(async () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="Set search"]')?.click(),
      );
    }
    expect(writes).toEqual([
      'https://office.example/v1/web-search',
      'https://studio.example/v1/web-search',
    ]);
    for (const id of ['archive', 'removed']) {
      await show(id);
      expect(host.querySelector('[role="status"]')).not.toBeNull();
      expect(host.textContent).not.toContain('Home account');
      expect(host.textContent).not.toContain('studio.example');
    }
    expect(client.getQueryData(keys.providers)).toEqual([{ name: 'Home account' }]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
