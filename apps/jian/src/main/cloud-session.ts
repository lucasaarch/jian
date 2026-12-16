/**
 * The main process is the OAuth client and owns the encrypted session. The renderer can
 * start or end sign-in and query public state. Cloud and Gateway bearer tokens stay here.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { CloudAccountState, GatewayConnection } from '../shared/desktop';
import type { GatewayTarget, GatewayVault } from './gateway-registry';

const clientId = 'jian-desktop';
const callbackPath = '/oauth/callback';
const cloudOrigin = 'https://cloud.usejian.app';

type Session = {
  accessToken: string;
  gatewayToken?: string;
  gatewayUrl?: string;
  refreshToken: string;
  expiresAt: number;
  account: { id: string; login: string };
};

export function createCloudSession({
  file,
  vault,
  openBrowser,
  onChange,
  origin = cloudOrigin,
}: {
  file: string;
  vault: GatewayVault;
  openBrowser: (url: string) => Promise<void>;
  onChange: () => void;
  origin?: string;
}) {
  const issuer = normalizeOrigin(origin);
  if (!issuer) throw new Error('Invalid Jian Cloud origin.');

  let session: Session | undefined;
  let login: AbortController | undefined;
  let lifetime = new AbortController();
  let pendingRefresh: Promise<Session | undefined> | undefined;
  let loginError: string | undefined;
  let writes = Promise.resolve();
  const ready = (async () => {
    try {
      const sealed = await readFile(file);
      if (!(await vault.available())) return;
      const { result } = await vault.decrypt(sealed);
      const stored: unknown = JSON.parse(result);
      if (isRecord(stored) && stored.issuer === issuer && isSession(stored.session)) {
        session = stored.session;
      }
    } catch {
      // A missing or unavailable OS credential leaves the app signed out.
    }
    onChange();
  })();

  function save(next?: Session) {
    const operation = writes.then(async () => {
      if (!next) {
        await rm(file, { force: true });
        return;
      }

      const sealed = await vault.encrypt(JSON.stringify({ issuer, session: next }));
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, sealed, { mode: 0o600, flag: 'wx' });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
    });
    writes = operation.catch(() => {});
    return operation;
  }

  async function tokenRequest(body: Record<string, string>, signal: AbortSignal) {
    const response = await fetch(`${issuer}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, ...body }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (response.status === 400 || response.status === 401) return;
    if (!response.ok) throw new Error('Jian Cloud could not issue a token.');
    return parseSession(await response.json());
  }

  async function updateSession(current: Session, signal: AbortSignal) {
    const next = await tokenRequest(
      { grant_type: 'refresh_token', refresh_token: current.refreshToken },
      signal,
    );
    if (signal.aborted || session !== current) return;
    if (!next || next.account.id !== current.account.id) {
      await save();
      if (session === current && !signal.aborted) {
        session = undefined;
        lifetime.abort();
        lifetime = new AbortController();
        onChange();
      }
      return;
    }
    await save(next);
    if (session === current && !signal.aborted) {
      session = next;
      if (next.gatewayUrl !== current.gatewayUrl) onChange();
    }
    return signal.aborted ? undefined : session;
  }

  async function tokens() {
    await ready;
    if (!session) return;
    if (session.expiresAt > Date.now() + 30_000) return session;
    pendingRefresh ??= updateSession(session, lifetime.signal).finally(() => {
      pendingRefresh = undefined;
    });
    return pendingRefresh;
  }

  async function authorize(flow: AbortController) {
    try {
      if (!(await vault.available()))
        throw new Error('Unlock your operating system credential store to sign in.');
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      const timeout = AbortSignal.any([flow.signal, AbortSignal.timeout(10 * 60_000)]);
      const callback = await listenForCode(state, timeout);
      const url = new URL('/oauth/authorize', issuer);
      url.search = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: callback.redirectUri,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
      }).toString();
      await openBrowser(url.href);
      const code = await callback.code;
      const next = await tokenRequest(
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: callback.redirectUri,
          code_verifier: verifier,
        },
        timeout,
      );
      if (!next) throw new Error('Jian Cloud refused the sign-in. Please try again.');
      if (flow.signal.aborted) return;
      await save(next);
      if (!flow.signal.aborted) {
        session = next;
        onChange();
      }
    } catch (error) {
      if (!flow.signal.aborted) {
        loginError = error instanceof Error ? error.message : 'Could not sign in to Jian Cloud.';
      }
    } finally {
      flow.abort();
      if (login === flow) login = undefined;
    }
  }

  function connection(): GatewayConnection | undefined {
    if (!session?.gatewayUrl) return;
    return {
      id: `cloud-${session.account.id}`,
      kind: 'remote',
      name: 'Jian Cloud',
      url: session.gatewayUrl,
    };
  }

  return {
    issuer,
    connection,
    target(id: string): GatewayTarget | undefined {
      const access = connection();
      if (!access || access.id !== id) return;
      return {
        address: access.url,
        signal: lifetime.signal,
        async getToken() {
          const current = await tokens();
          return connection()?.id === id && current?.gatewayUrl === access.url
            ? current?.gatewayToken
            : undefined;
        },
        async getCloudToken() {
          const current = await tokens();
          return connection()?.id === id && current?.gatewayUrl === access.url
            ? current?.accessToken
            : undefined;
        },
      };
    },
    async status(): Promise<CloudAccountState> {
      await ready;
      if (session) return { status: 'connected', login: session.account.login };
      return login ? { status: 'authorizing' } : { status: 'disconnected', error: loginError };
    },
    async start() {
      await ready;
      if (login || session) return;
      loginError = undefined;
      login = new AbortController();
      void authorize(login);
    },
    async signOut() {
      await ready;
      login?.abort();
      login = undefined;
      loginError = undefined;
      const current = session;
      const refresh = pendingRefresh;
      session = undefined;
      lifetime.abort();
      lifetime = new AbortController();
      const clear = save();
      onChange();
      await clear;
      await refresh?.catch(() => {});
      if (current) {
        await fetch(`${issuer}/oauth/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: clientId, token: current.refreshToken }),
          redirect: 'error',
          signal: AbortSignal.timeout(5_000),
        }).catch(() => {});
      }
    },
    async cloudAccess() {
      const signal = lifetime.signal;
      const token = (await tokens())?.accessToken;
      return token && !signal.aborted ? { token, signal } : undefined;
    },
  };
}

export type CloudSession = ReturnType<typeof createCloudSession>;

/** Bind only IPv4 loopback. Check the exact path, Host, and state before consuming the callback. */
async function listenForCode(state: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let redirectUri = '';
  let settle!: (value: string) => void;
  let reject!: (error: unknown) => void;
  const code = new Promise<string>((resolve, fail) => {
    settle = resolve;
    reject = fail;
  });
  // A browser may complete or the signal may abort before the caller awaits openBrowser.
  void code.catch(() => {});
  const server = createServer((request, response) => {
    const expected = new URL(redirectUri);
    const received = URL.parse(request.url ?? '/', expected.origin);
    const returnedState = Buffer.from(received?.searchParams.get('state') ?? '');
    const expectedState = Buffer.from(state);
    if (
      request.method !== 'GET' ||
      request.headers.host !== expected.host ||
      received?.origin !== expected.origin ||
      received.pathname !== callbackPath ||
      returnedState.length !== expectedState.length ||
      !timingSafeEqual(returnedState, expectedState)
    ) {
      response.writeHead(404).end();
      return;
    }

    const authorizationCode = received.searchParams.get('code');
    response
      .writeHead(authorizationCode ? 200 : 400, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        Connection: 'close',
      })
      .end(
        authorizationCode ? 'Sign-in complete. Return to Jian.' : 'Sign-in failed. Return to Jian.',
      );
    if (authorizationCode) settle(authorizationCode);
    else reject(new Error('Jian Cloud sign-in was cancelled.'));
    server.close();
  });
  await new Promise<void>((resolve, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not start the Jian Cloud sign-in callback.');
  }
  redirectUri = `http://127.0.0.1:${address.port}${callbackPath}`;
  const abort = () => {
    server.close();
    server.closeAllConnections();
    reject(new Error('Jian Cloud sign-in did not finish in time.'));
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  server.once('close', () => signal.removeEventListener('abort', abort));
  return { redirectUri, code };
}

function parseSession(value: unknown): Session {
  if (
    !isRecord(value) ||
    typeof value.expires_in !== 'number' ||
    !Number.isFinite(value.expires_in)
  ) {
    throw new Error('Jian Cloud returned an invalid session.');
  }
  const session = {
    account: value.account,
    accessToken: value.access_token,
    gatewayToken: value.gateway_token,
    gatewayUrl: value.gateway_url,
    refreshToken: value.refresh_token,
    expiresAt: Date.now() + value.expires_in * 1000,
  };
  if (!isSession(session)) throw new Error('Jian Cloud returned an invalid session.');
  return session;
}

function isSession(value: unknown): value is Session {
  return (
    isRecord(value) &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    typeof value.accessToken === 'string' &&
    typeof value.refreshToken === 'string' &&
    (value.gatewayUrl === undefined ||
      (typeof value.gatewayUrl === 'string' &&
        normalizeOrigin(value.gatewayUrl) === value.gatewayUrl &&
        typeof value.gatewayToken === 'string')) &&
    isAccount(value.account)
  );
}

function isAccount(value: unknown): value is Session['account'] {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.id) &&
    typeof value.login === 'string'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function normalizeOrigin(value: string) {
  const url = URL.parse(value);
  if (
    url &&
    url.href === `${url.origin}/` &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  )
    return url.origin;
}
