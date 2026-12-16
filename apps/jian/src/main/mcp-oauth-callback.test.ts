import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareMcpOAuthCallback } from './mcp-oauth-callback';

const state = 'a'.repeat(64);

function authorization(redirectUri: string, endpoint = 'https://auth.example.com/authorize') {
  const url = new URL(endpoint);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  return url;
}

test('ignores an unrelated callback and accepts the login bound to the listener', async (t) => {
  const listener = await prepareMcpOAuthCallback();
  t.after(() => listener.close());
  const result = listener.authorize(authorization(listener.redirectUri).href, async () => {
    const invalid = await fetch(`${listener.redirectUri}?code=unrelated&state=wrong`);
    assert.equal(invalid.status, 404);
    await invalid.body?.cancel();

    const valid = await fetch(`${listener.redirectUri}?code=fixture-code&state=${state}`);
    assert.equal(valid.status, 200);
    await valid.body?.cancel();
  });

  assert.deepEqual(await result, { code: 'fixture-code', state, issuer: undefined });
});

test('rejects an authorization URL that redirects outside the Desktop callback', async (t) => {
  const listener = await prepareMcpOAuthCallback();
  t.after(() => listener.close());
  await assert.rejects(
    listener.authorize(authorization('https://example.com/callback').href, async () => {
      assert.fail('The browser should not be opened for another redirect URI.');
    }),
    /invalid/,
  );
});

test('allows HTTP authorization only for a loopback provider', async (t) => {
  const listener = await prepareMcpOAuthCallback();
  t.after(() => listener.close());
  const remote = authorization(listener.redirectUri, 'http://auth.example.com/authorize');
  await assert.rejects(
    listener.authorize(remote.href, async () => assert.fail('Opened a remote HTTP URL.')),
    /invalid/,
  );

  const local = authorization(listener.redirectUri, 'http://localhost:8181/authorize');
  const result = listener.authorize(local.href, async (target) => {
    assert.equal(target, local.href);
    const callback = await fetch(`${listener.redirectUri}?code=local-code&state=${state}`);
    assert.equal(callback.status, 200);
    await callback.body?.cancel();
  });
  assert.equal((await result).code, 'local-code');
});

test('cancelling a pending browser authorization releases the loopback listener', async (t) => {
  const listener = await prepareMcpOAuthCallback();
  t.after(() => listener.close());
  const result = listener.authorize(authorization(listener.redirectUri).href, async () => {});
  listener.close();
  await assert.rejects(result, /cancelled/);
  await assert.rejects(fetch(listener.redirectUri));
});
