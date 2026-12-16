/**
 * Bind a custom MCP login to a temporary Desktop callback. The Gateway owns
 * the OAuth state and only the returned authorization code crosses IPC.
 */
import { randomBytes } from 'node:crypto';
import { listenForOAuthCallback } from './oauth-loopback';

const duration = 5 * 60_000;
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

export async function prepareMcpOAuthCallback() {
  const id = randomBytes(16).toString('hex');
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(duration)]);
  let expectedState: string | undefined;
  const { redirectUri, result } = await listenForOAuthCallback({
    pathname: `/oauth/${id}`,
    signal,
    state: () => expectedState,
    interrupted: 'MCP authorization timed out.',
    rejected: 'MCP authorization was denied or the provider returned an invalid response.',
  });

  function close(message = 'MCP authorization was cancelled.') {
    controller.abort(new Error(message));
  }

  async function authorize(authorizationUrl: string, openBrowser: (url: string) => Promise<void>) {
    const url = URL.parse(authorizationUrl);
    const state = url?.searchParams.get('state');
    const localHttp = url?.protocol === 'http:' && loopbackHosts.has(url.hostname);
    if (
      signal.aborted ||
      expectedState ||
      !url ||
      (url.protocol !== 'https:' && !localHttp) ||
      url.username ||
      url.password ||
      url.hash ||
      url.searchParams.get('redirect_uri') !== redirectUri ||
      url.searchParams.getAll('redirect_uri').length !== 1 ||
      url.searchParams.getAll('state').length !== 1 ||
      !state ||
      !/^[a-f0-9]{64}$/.test(state)
    ) {
      throw new Error('The MCP authorization URL is invalid.');
    }
    expectedState = state;
    void openBrowser(url.href).catch(() =>
      close('Could not open the browser for MCP authorization.'),
    );
    return result;
  }

  return { id, redirectUri, authorize, close };
}
