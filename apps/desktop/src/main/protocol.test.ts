import { net, protocol } from 'electron';
import { expect, it, vi } from 'vitest';
import { LOCAL_GATEWAY_ID } from '../shared/bridge';
import { GatewayStore } from './gateways/store';
import { handleScheme } from './protocol';

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  net: { fetch: vi.fn() },
  protocol: { handle: vi.fn<(scheme: string, handler: RequestHandler) => void>() },
}));

type RequestHandler = (request: Request) => Promise<Response>;

it('answers while the local gateway is starting and forwards once it listens', async () => {
  const store = new GatewayStore();
  store.setLocal(undefined, 'test-token');
  handleScheme(store, { dir: '/unused' });
  const handler = vi.mocked(protocol.handle).mock.calls[0]?.[1];
  if (!handler) throw new Error('Missing jian protocol handler');
  const request = new Request(`jian://app/gateway/${LOCAL_GATEWAY_ID}/health?check=1`);

  const starting = await handler(request);
  expect(starting.status).toBe(503);
  expect(await starting.json()).toEqual({ error: 'The local gateway is not ready.' });

  vi.mocked(net.fetch).mockImplementation(async (url, init) =>
    Response.json({ url, authorization: new Headers(init?.headers).get('authorization') }),
  );
  store.setLocal('http://127.0.0.1:4310', 'test-token');
  const ready = await handler(request);
  expect(await ready.json()).toEqual({
    url: 'http://127.0.0.1:4310/health?check=1',
    authorization: 'Bearer test-token',
  });

  store.setLocal(undefined, 'test-token');
  expect((await handler(request)).status).toBe(503);
});
