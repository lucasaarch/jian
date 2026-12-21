import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { LOCAL_GATEWAY_UNAVAILABLE_HEADER } from '../shared/desktop';
import { GATEWAY_CACHE_HEADER } from '../shared/gateway-cache';
import { GatewayDiskCache } from './gateway-cache';
import { proxyGatewayRequest } from './gateway-proxy';
import { GatewayRegistry } from './gateway-registry';

async function serve(t: TestContext, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

const testVault = {
  available: async () => true,
  encrypt: async (token: string) => Buffer.from(token).reverse(),
  decrypt: async (sealed: Buffer) => ({
    result: Buffer.from(sealed).reverse().toString(),
    shouldReEncrypt: false,
  }),
};

async function profile(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'jian-gateways-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'gateways.json');
}

function sendAgents(_: Parameters<RequestListener>[0], response: Parameters<RequestListener>[1]) {
  response.writeHead(200, { 'Content-Type': 'application/json' }).end('[]');
}

test('registers two credentials for the same origin without mixing or exposing them', async (t) => {
  const url = await serve(t, sendAgents);
  const file = await profile(t);
  const local = { token: 'synthetic-local' };
  const registry = new GatewayRegistry(local, file, testVault, () => {});
  const [first, second] = await Promise.all([
    registry.connect({ url: ` ${url}/ `, token: 'synthetic-first', name: 'First tenant' }),
    registry.connect({ url, token: 'synthetic-second', name: 'Second tenant' }),
  ]);

  assert.notEqual(first.id, second.id);
  assert.deepEqual(first, { id: first.id, kind: 'remote', name: 'First tenant', url });
  assert.equal(registry.list()[0]?.id, 'local');
  assert.equal(registry.target('local')?.token, 'synthetic-local');
  assert.equal(registry.target(first.id)?.token, 'synthetic-first');
  assert.equal(registry.target(second.id)?.token, 'synthetic-second');
  assert.ok(!(await readFile(file, 'utf8')).includes('synthetic-first'));

  const restored = new GatewayRegistry(local, file, testVault, () => {});
  await restored.ready;
  assert.deepEqual(restored.list(), registry.list());
  assert.equal(restored.target(first.id)?.token, 'synthetic-first');

  await restored.disconnect(first.id);
  const remaining = new GatewayRegistry(local, file, testVault, () => {});
  await remaining.ready;
  assert.equal(remaining.target(first.id), undefined);
  assert.equal(remaining.target(second.id)?.token, 'synthetic-second');
});

test('rejects unsafe origins and never follows a redirect carrying gateway credentials', async (t) => {
  const file = await profile(t);
  const registry = new GatewayRegistry({ token: 'synthetic-local' }, file, testVault, () => {});
  let redirected = 0;
  const remote = await serve(t, (_request, response) => {
    redirected += 1;
    response.writeHead(200).end();
  });
  const url = await serve(t, (_request, response) =>
    response.writeHead(302, { Location: `${remote}/v1/agents` }).end(),
  );
  for (const address of [
    'http://example.test',
    'http://127.example.test',
    `${url}/health`,
    `${url}/?a=b`,
    `${url}/#`,
  ]) {
    await assert.rejects(registry.connect({ url: address, token: 'synthetic-token' }));
  }
  await assert.rejects(registry.connect({ url, token: 'synthetic-token' }));
  assert.equal(redirected, 0);
  assert.equal(registry.list().length, 1);
});

test('rejects a token refused by the catalog even if health passes', async (t) => {
  const url = await serve(t, (request, response) => {
    if (request.url === '/health') return sendAgents(request, response);
    response.writeHead(401).end();
  });
  const registry = new GatewayRegistry(
    { token: 'synthetic-local' },
    await profile(t),
    testVault,
    () => {},
  );
  await assert.rejects(registry.connect({ url, token: 'synthetic-invalid' }), /refused/i);
  assert.equal(registry.list().length, 1);
});

test('cannot redirect a saved credential by replacing its origin in the profile', async (t) => {
  const url = await serve(t, sendAgents);
  const replacement = await serve(t, sendAgents);
  const file = await profile(t);
  const local = { token: 'synthetic-local' };
  const registry = new GatewayRegistry(local, file, testVault, () => {});
  const { id } = await registry.connect({ url, token: 'synthetic-remote' });

  const saved = await readFile(file, 'utf8');
  await writeFile(file, saved.replace(url, replacement));
  const restored = new GatewayRegistry(local, file, testVault, () => {});
  await restored.ready;
  assert.equal(restored.target(id)?.token, undefined);
});

test('forwards import previews and submissions only to the built-in local gateway', async (t) => {
  const origin = await serve(t, async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        path: request.url,
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString(),
      }),
    );
  });
  const gateways = { target: () => ({ address: origin, token: 'synthetic-local' }) };
  for (const source of ['codex', 'claude']) {
    const path = `/v1/local/imports/${source}`;
    for (const method of ['GET', 'POST']) {
      const body = method === 'POST' ? JSON.stringify({ ids: ['fixture:skill'] }) : undefined;
      const request = (id: string) =>
        new Request(`jian://app/gateways/${id}${path}`, { method, body });
      const local = await proxyGatewayRequest(request('local'), gateways);
      assert.equal(local?.status, 200);
      assert.deepEqual(await local.json(), {
        path,
        authorization: 'Bearer synthetic-local',
        body: body ?? '',
      });
      assert.equal((await proxyGatewayRequest(request('remote'), gateways))?.status, 404);
    }
  }
});

test('delegates the Cloud account only to the local and managed Gateway runtime routes', async (t) => {
  const received: (string | string[] | undefined)[] = [];
  const url = await serve(t, (request, response) => {
    received.push(request.headers['x-jian-cloud-access']);
    sendAgents(request, response);
  });
  const registry = new GatewayRegistry(
    { address: url, token: 'local-gateway-token' },
    await profile(t),
    testVault,
    () => {},
    {
      connection: () => undefined,
      target: (id) =>
        id === 'managed'
          ? {
              address: url,
              token: 'managed-gateway-token',
              getCloudToken: async () => 'managed-cloud-session',
            }
          : undefined,
      signOut: async () => {},
      cloudAccess: async () => ({
        token: 'desktop-cloud-session',
        signal: new AbortController().signal,
      }),
    },
  );
  const remote = await registry.connect({ url, token: 'self-hosted-gateway-token' });
  received.length = 0;

  for (const [id, path, method] of [
    ['local', '/v1/projects/github/repositories', 'GET'],
    ['local', '/v1/agents', 'GET'],
    ['managed', '/v1/llm/agents/c7fdba40-a455-4014-8c83-347c06f4e0b5/conversations/stream', 'POST'],
    ['managed', '/v1/media/live', 'POST'],
    [remote.id, '/v1/media/live', 'POST'],
    [remote.id, '/v1/projects/github/repositories', 'GET'],
  ] as const) {
    const response = await proxyGatewayRequest(
      new Request(`jian://app/gateways/${id}${path}`, {
        method,
        headers: { 'x-jian-cloud-access': 'renderer-supplied-token' },
      }),
      registry,
    );
    assert.equal(response?.status, 200);
  }
  assert.deepEqual(received, [
    'desktop-cloud-session',
    undefined,
    'managed-cloud-session',
    'managed-cloud-session',
    undefined,
    undefined,
  ]);
});

test('streams an event through the matching gateway and closes it when disconnected', async (t) => {
  let close = () => {};
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  const remote = await serve(t, (request, response) => {
    if (request.url === '/v1/catalog') return sendAgents(request, response);
    response.on('close', close);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify(request.headers)}\n\n`);
  });
  const local = await serve(t, sendAgents);
  const registry = new GatewayRegistry(
    { address: local, token: 'synthetic-local' },
    await profile(t),
    testVault,
    () => {},
  );
  const { id } = await registry.connect({ url: remote, token: 'synthetic-remote' });

  const response = await proxyGatewayRequest(
    new Request(`jian://app/gateways/${id}/v1/events`, {
      headers: {
        accept: 'text/event-stream',
        authorization: 'Bearer synthetic-renderer',
        cookie: 'local=synthetic',
        'last-event-id': 'previous',
        'x-other': 'synthetic-other',
      },
    }),
    registry,
  );
  const reader = response?.body?.getReader();
  assert.ok(reader);
  const frame = await reader.read();
  const headers = JSON.parse(new TextDecoder().decode(frame.value).slice(6));
  assert.equal(headers.authorization, 'Bearer synthetic-remote');
  assert.equal(headers.accept, 'text/event-stream');
  assert.equal(headers['last-event-id'], 'previous');
  assert.equal(headers.cookie, undefined);
  assert.equal(headers['x-other'], undefined);

  await registry.disconnect(id);
  await assert.rejects(reader.read());
  await closed;
  const missing = await proxyGatewayRequest(
    new Request(`jian://app/gateways/${id}/v1/events`),
    registry,
  );
  const localAlias = await proxyGatewayRequest(new Request('jian://app/v1/agents'), registry);
  assert.equal(missing?.status, 404);
  assert.equal(localAlias?.status, 200);
});

test('the proxy warms the catalog on disk and keeps login and event responses out of it', async (t) => {
  const catalog = { agents: { items: [], total: 0 }, providers: { items: [], total: 0 } };
  let requests = 0;
  const origin = await serve(t, (request, response) => {
    requests++;
    assert.equal(request.headers[GATEWAY_CACHE_HEADER], undefined);
    if (request.url === '/v1/events') {
      return response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: {}\n\n');
    }
    return response
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(request.url === '/v1/catalog' ? catalog : { status: 'pending' }));
  });

  const path = `${await profile(t)}-cache`;
  const cache = new GatewayDiskCache(path);
  const online = { target: () => ({ address: origin, token: 'synthetic-token' }) };
  const offline = { target: () => ({ token: 'synthetic-token' }) };
  const read = (route: string) =>
    new Request(`jian://app/gateways/local${route}`, {
      headers: { [GATEWAY_CACHE_HEADER]: 'read' },
    });
  const warm = await proxyGatewayRequest(
    new Request('jian://app/gateways/local/v1/catalog', {
      headers: { [GATEWAY_CACHE_HEADER]: 'warm' },
    }),
    online,
    cache,
  );
  assert.equal(warm?.status, 204);
  assert.equal(warm?.body, null);

  const saved = await proxyGatewayRequest(read('/v1/catalog'), offline, new GatewayDiskCache(path));
  assert.deepEqual(await saved?.json(), catalog);
  assert.equal(requests, 1);

  for (const route of [
    '/v1/providers/openai/device-login/0533bdb4-6129-44a4-9422-511f0d5dfb3f',
    '/v1/events',
  ]) {
    const response = await proxyGatewayRequest(new Request(`jian://app${route}`), online, cache);
    assert.equal(response?.status, 200);
    await response?.text();
    assert.equal((await proxyGatewayRequest(read(route), offline, cache))?.status, 404);
  }
});

test('the proxy forwards agent memory requests with their query and gateway credentials', async (t) => {
  const base = '/v1/agents/1262fe88-bfd2-472d-a35e-f80a7f3cee20/memories';
  const origin = await serve(t, (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer synthetic-token');
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ method: request.method, path: request.url }));
  });
  const gateways = { target: () => ({ address: origin, token: 'synthetic-token' }) };

  for (const [method, path] of [
    ['GET', `${base}?offset=0&query=green+tea&kind=flash`],
    ['GET', `${base}/tea`],
    ['PUT', `${base}/tea/links/preferences`],
    ['DELETE', `${base}/tea`],
  ]) {
    const response = await proxyGatewayRequest(
      new Request(`jian://app/gateways/local${path}`, { method }),
      gateways,
    );
    assert.equal(response?.status, 200);
    assert.deepEqual(await response?.json(), { method, path });
  }
  const unsupported = await proxyGatewayRequest(
    new Request(`jian://app/gateways/local${base}/tea/unknown`),
    gateways,
  );
  assert.equal(unsupported?.status, 404);
});

test('only the desktop proxy can mark a local gateway outage', async (t) => {
  const local = await proxyGatewayRequest(new Request('jian://app/gateways/local/health'), {
    target: () => ({ address: undefined, token: 'synthetic-token' }),
  });
  assert.equal(local?.status, 503);
  assert.equal(local?.headers.get(LOCAL_GATEWAY_UNAVAILABLE_HEADER), '1');

  const origin = await serve(t, (_request, response) => {
    response.writeHead(503, { [LOCAL_GATEWAY_UNAVAILABLE_HEADER]: '1' }).end();
  });
  const remote = await proxyGatewayRequest(new Request('jian://app/gateways/remote/health'), {
    target: () => ({ address: origin, token: 'synthetic-token' }),
  });
  assert.equal(remote?.status, 503);
  assert.equal(remote?.headers.get(LOCAL_GATEWAY_UNAVAILABLE_HEADER), null);
  await remote?.body?.cancel();
});

test('proxies generated PNGs without opening executable image types', async (t) => {
  const pngPath = '/v1/media/images/f9cebabc-c1b4-4887-a582-47108b09898b';
  const svgPath = '/v1/media/images/d2ac60c1-04b3-4f81-8caa-b51df73025a9';
  const origin = await serve(t, (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer synthetic-token');
    response
      .writeHead(200, { 'content-type': request.url === pngPath ? 'image/png' : 'image/svg+xml' })
      .end('fixture');
  });
  const gateways = { target: () => ({ address: origin, token: 'synthetic-token' }) };
  const png = await proxyGatewayRequest(
    new Request(`jian://app/gateways/local${pngPath}`),
    gateways,
  );
  const svg = await proxyGatewayRequest(
    new Request(`jian://app/gateways/local${svgPath}`),
    gateways,
  );
  assert.equal(png?.headers.get('content-type'), 'image/png');
  assert.equal(png?.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await png?.text(), 'fixture');
  assert.equal(svg?.headers.get('content-type'), 'application/octet-stream');
  await svg?.body?.cancel();
});

test('serves artifact preview HTML only through its isolated proxy policy', async (t) => {
  const previewPath =
    '/v1/agents/11111111-1111-4111-8111-111111111111/conversations/22222222-2222-4222-8222-222222222222/artifacts/33333333-3333-4333-8333-333333333333/versions/2/preview';
  const origin = await serve(t, (request, response) => {
    assert.equal(request.url, previewPath);
    assert.equal(request.headers.authorization, 'Bearer synthetic-token');
    response
      .writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': 'default-src *; connect-src https:',
      })
      .end('<!doctype html><script>document.body.textContent = "preview";</script>');
  });
  const preview = await proxyGatewayRequest(
    new Request(`jian://app/gateways/local${previewPath}`),
    { target: () => ({ address: origin, token: 'synthetic-token' }) },
  );
  assert.equal(preview?.headers.get('content-type'), 'text/html; charset=utf-8');
  const policy = preview?.headers.get('content-security-policy') ?? '';
  assert.match(policy, /script-src 'unsafe-inline'/);
  assert.match(policy, /connect-src 'none'/);
  assert.match(policy, /frame-ancestors 'self'/);
  assert.match(policy, /sandbox allow-scripts/);
  assert.doesNotMatch(policy, /connect-src https:/);
  assert.equal(preview?.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await preview?.text(), /document\.body\.textContent/);
});

test('authenticates audio requests and only serves MP3 inline on the audio route', async (t) => {
  const audioPath = '/v1/media/audio/f9cebabc-c1b4-4887-a582-47108b09898b';
  const origin = await serve(t, (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer synthetic-token');
    if (request.url === '/v1/media/transcriptions') {
      assert.equal(request.method, 'POST');
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"Fixture"}');
    } else {
      response
        .writeHead(200, {
          'content-type': request.url === audioPath ? 'audio/mpeg' : 'text/html',
        })
        .end('fixture');
    }
  });
  const gateways = { target: () => ({ address: origin, token: 'synthetic-token' }) };
  const audio = await proxyGatewayRequest(new Request(`jian://app${audioPath}`), gateways);
  assert.equal(audio?.headers.get('content-type'), 'audio/mpeg');
  assert.equal(await audio?.text(), 'fixture');
  const bad = await proxyGatewayRequest(new Request(`jian://app${audioPath}?bad=1`), gateways);
  assert.equal(bad?.headers.get('content-type'), 'application/octet-stream');
  await bad?.body?.cancel();
  const transcript = await proxyGatewayRequest(
    new Request('jian://app/v1/media/transcriptions', {
      method: 'POST',
      body: '{}',
    }),
    gateways,
  );
  assert.deepEqual(await transcript?.json(), { text: 'Fixture' });
});

test('model lookups reuse disk and refresh after a successful provider change', async (t) => {
  let catalog = '[{"id":"first-model"}]';
  let reads = 0;
  const origin = await serve(t, (request, response) => {
    if (request.url?.startsWith('/v1/llm/')) {
      reads++;
      return response.writeHead(200, { 'content-type': 'application/json' }).end(catalog);
    }
    if (
      request.method === 'PATCH' &&
      request.url === '/v1/providers/e37c80aa-ff88-4b0f-b262-11562d631d48'
    ) {
      catalog = '[{"id":"updated-model"}]';
      return response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    }
    return response.writeHead(400).end();
  });
  const cache = new GatewayDiskCache(`${await profile(t)}-cache`);
  const online = { target: () => ({ token: 'synthetic-token', address: origin }) };
  const offline = { target: () => ({ token: 'synthetic-token' }) };
  const route = '/v1/llm/models?provider=openai&accountId=e37c80aa-ff88-4b0f-b262-11562d631d48';
  const imageRoute = '/v1/llm/image-models?provider=openai';
  const send = (path: string, method = 'GET', target = online as typeof online | typeof offline) =>
    proxyGatewayRequest(new Request(`jian://app/gateways/local${path}`, { method }), target, cache);

  assert.equal(await (await send(route))?.text(), catalog);
  assert.equal(await (await send(imageRoute))?.text(), catalog);
  assert.equal(await (await send(route, 'GET', offline))?.text(), catalog);
  assert.equal(
    (await send('/v1/providers/94db489a-b741-4ac2-a244-40f2156ab92d', 'PATCH'))?.status,
    400,
  );
  assert.equal(await (await send(route))?.text(), catalog);
  assert.equal(reads, 2);

  assert.equal(
    (await send('/v1/providers/e37c80aa-ff88-4b0f-b262-11562d631d48', 'PATCH'))?.status,
    200,
  );
  assert.equal(await (await send(route))?.text(), '[{"id":"updated-model"}]');
  assert.equal(await (await send(imageRoute))?.text(), '[{"id":"updated-model"}]');
  assert.equal(reads, 4);
});
