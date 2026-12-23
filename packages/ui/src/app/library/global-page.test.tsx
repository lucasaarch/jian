import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryNavigation } from '../../platform/navigation';
import { DirectoryProvider, index, storageKey } from './directory';
import { GlobalPage } from './global-page';

const sources = ['north', 'south'].map((id) => ({
  id,
  name: id,
  state: 'online',
  status: 'Connected',
  available: true,
  connection: {
    origin: `https://${id}.example.test`,
    headers: {},
    host: 'desktop' as const,
    credentials: 'same-origin' as const,
  },
}));
const open = vi.fn();
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
const client = new QueryClient();
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  client.clear();
  index.clear();
  localStorage.clear();
  open.mockClear();
});
function serve() {
  vi.stubGlobal('fetch', async (req: Request) => {
    const url = new URL(req.url);
    const id = url.hostname.split('.')[0];
    const item = {
      id: 'same',
      sessionId: 'same',
      title: `${id} report`,
      authorName: 'River',
      updatedAt: id === 'north' ? '2026-01-01' : '2026-02-01',
      type: 'markdown',
      pinned: false,
      version: 1,
      publicPath: '/secret-link',
    };
    if (url.pathname === '/v1/session-artifacts')
      return Response.json({
        items: url.searchParams.get('pinned') === 'true' ? [] : [item],
        nextCursor: null,
      });
    if (url.pathname === '/v1/artifact-folders')
      return Response.json({ folders: [], projects: [] });
    if (url.pathname === '/v1/profiles') return Response.json([]);
    if (url.pathname === '/v1/custom-connectors')
      return Response.json([{ name: 'localtool', enabled: true }]);
    if (url.pathname === '/v1/mcp-servers') return Response.json([]);
    return Response.json({
      mode: 'server',
      configured: true,
      app: {},
      accounts: [{ login: id, handle: id }],
      callbackUrl: 'https://example.test',
    });
  });
}
async function render(path: string) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  document.body.append(host);
  root = createRoot(host);
  memoryNavigation.go(path);
  serve();
  const draw = (gateways: typeof sources) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <DirectoryProvider directory={{ active: 'north', gateways, open }}>
            <GlobalPage phone={false} />
          </DirectoryProvider>
        </QueryClientProvider>,
      ),
    );
  await draw(sources);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  return draw;
}
it('merges colliding ids by origin and time, routes to the right gateway and drops revoked metadata', async () => {
  const draw = await render('/artifacts');
  const cards = () => [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Open "]')];
  expect(cards().map((b) => b.getAttribute('aria-label'))).toEqual([
    'Open south report',
    'Open north report',
  ]);
  await act(async () => cards()[0]?.click());
  expect(open).toHaveBeenCalledWith('south', '/artifacts/south/same');
  expect(localStorage.getItem(storageKey('south'))).not.toContain('secret-link');
  await draw(
    sources.map((s) =>
      s.id === 'south' ? { ...s, state: 'offline', available: false, status: 'Offline' } : s,
    ),
  );
  expect(host.textContent).toContain('south report');
  expect(cards()).toHaveLength(1);
  await draw(sources.map((s) => ({ ...s, state: 'unauthorized', available: false })));
  expect(localStorage.getItem(storageKey('south'))).toBeNull();
  expect(host.textContent).not.toContain('south report');
});
it('groups native accounts but keeps two same-name custom servers distinct', async () => {
  await render('/plugins');
  const rows = [...host.querySelectorAll('li')].map((r) => r.textContent);
  expect(rows.filter((r) => r?.includes('localtool'))).toHaveLength(2);
  expect(rows.filter((r) => r?.includes('GitHub'))).toHaveLength(1);
  expect(rows.find((r) => r?.includes('GitHub'))).toContain('2 connections');
  expect(host.textContent).not.toContain('private-command');
  expect(host.textContent).not.toContain('Skills');
});
