import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { proxyCloudRequest } from './cloud-proxy';
import { createCloudSession } from './cloud-session';

test('Desktop uses PKCE and keeps Cloud credentials out of the renderer', async () => {
  const account = { id: '615d5447-80bd-4400-9ed7-47bc1a339f86', login: 'fixture-owner' };
  const directory = await mkdtemp(join(tmpdir(), 'jian-cloud-session-'));
  let authUrl: URL | undefined;
  let resolveConnected!: () => void;
  let refreshed = false;
  let revoked = false;
  const connected = new Promise<void>((resolve) => {
    resolveConnected = resolve;
  });

  const cloudServer = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      if (request.url === '/oauth/token') {
        const grant = form.get('grant_type');
        if (grant === 'authorization_code') {
          assert.equal(form.get('redirect_uri'), authUrl?.searchParams.get('redirect_uri'));
          assert.equal(form.get('code'), 'fixture-cloud-code');
          const proof = createHash('sha256')
            .update(form.get('code_verifier') ?? '')
            .digest('base64url');
          assert.equal(proof, authUrl?.searchParams.get('code_challenge'));
        } else {
          assert.equal(grant, 'refresh_token');
          assert.equal(form.get('refresh_token'), 'fixture-refresh-token');
          refreshed = true;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            account,
            access_token: 'fixture-plugin-token',
            gateway_token: 'fixture-gateway-token',
            gateway_url: 'https://gateway.example.test',
            refresh_token: refreshed ? 'fixture-rotated-token' : 'fixture-refresh-token',
            expires_in: refreshed ? 300 : 1,
          }),
        );
      } else if (request.url === '/oauth/revoke') {
        assert.equal(form.get('token'), 'fixture-rotated-token');
        revoked = true;
        response.writeHead(200).end();
      } else if (request.url === '/v1/plugins/github/connections') {
        assert.equal(request.headers.authorization, 'Bearer fixture-plugin-token');
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('[]');
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  cloudServer.listen(0, '127.0.0.1');
  await once(cloudServer, 'listening');
  const address = cloudServer.address();
  if (!address || typeof address === 'string') throw new Error('Expected a port');

  const file = join(directory, 'session');
  const session = createCloudSession({
    file,
    origin: `http://127.0.0.1:${address.port}`,
    vault: {
      available: async () => true,
      encrypt: async (clear) => Buffer.from(clear).reverse(),
      decrypt: async (sealed) => ({
        result: Buffer.from(sealed).reverse().toString(),
        shouldReEncrypt: false,
      }),
    },
    async openBrowser(url) {
      authUrl = new URL(url);
      assert.equal(authUrl.pathname, '/oauth/authorize');
      const redirect = new URL(authUrl.searchParams.get('redirect_uri') ?? '');
      redirect.searchParams.set('code', 'fixture-cloud-code');
      redirect.searchParams.set('state', 'unrelated');
      assert.equal((await fetch(redirect)).status, 404);
      redirect.searchParams.set('state', authUrl.searchParams.get('state') ?? '');
      assert.equal((await fetch(redirect)).status, 200);
    },
    onChange() {
      if (session.connection()) resolveConnected();
    },
  });
  try {
    const cloudRequest = (path: string, method = 'GET') =>
      proxyCloudRequest(new Request(`jian://app/cloud/v1/cloud/${path}`, { method }), session);
    assert.equal((await cloudRequest('account', 'POST'))?.status, 202);
    await Promise.race([
      connected,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Desktop sign-in timed out')), 3_000).unref();
      }),
    ]);
    assert.deepEqual(await (await cloudRequest('account'))?.json(), {
      status: 'connected',
      login: account.login,
    });
    assert.ok(!(await readFile(file, 'utf8')).includes('fixture-refresh-token'));
    assert.equal(
      await session.target(`cloud-${account.id}`)?.getToken?.(),
      'fixture-gateway-token',
    );
    assert.deepEqual(await (await cloudRequest('plugins/github/connections'))?.json(), []);
    assert.equal((await cloudRequest('plugins/github/callback'))?.status, 404);
    assert.equal((await cloudRequest('account', 'DELETE'))?.status, 204);
    assert.equal(revoked, true);
    assert.equal(session.connection(), undefined);
    assert.equal((await cloudRequest('plugins/github/connections'))?.status, 401);
  } finally {
    await session.signOut();
    await new Promise<void>((resolve) => cloudServer.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
