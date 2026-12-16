/**
 * Receive one authorization code on IPv4 loopback. Both Jian Cloud and MCP
 * use the same Host, path, and state checks. A mismatched request must not
 * consume the callback because the user's real browser response can follow it.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const host = '127.0.0.1';

function sameState(actual: string | null, expected: string | undefined) {
  if (!actual || !expected) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function listenForOAuthCallback({
  pathname,
  state,
  signal,
  interrupted,
  rejected,
}: {
  pathname: string;
  state: () => string | undefined;
  signal: AbortSignal;
  interrupted: string;
  rejected: string;
}) {
  signal.throwIfAborted();
  let expected: URL | undefined;
  let closed = false;
  let complete:
    | ((result: { code: string; state: string; issuer?: string } | Error) => void)
    | undefined;
  const result = new Promise<{ code: string; state: string; issuer?: string }>(
    (resolve, reject) => {
      complete = (value) => {
        if (value instanceof Error) reject(value);
        else resolve(value);
      };
    },
  );

  // A callback or abort can arrive before the caller finishes opening the system browser.
  void result.catch(() => {});
  const server = createServer({ requestTimeout: 5000, headersTimeout: 3000 }, (req, res) => {
    const url = expected && URL.parse(req.url ?? '', expected.origin);
    const returnedState = url?.searchParams.get('state');
    if (
      closed ||
      !expected ||
      !url ||
      req.method !== 'GET' ||
      req.headers.host !== expected.host ||
      url.origin !== expected.origin ||
      url.pathname !== pathname ||
      url.searchParams.getAll('state').length !== 1 ||
      !sameState(returnedState ?? null, state())
    ) {
      res.writeHead(404, { Connection: 'close' }).end();
      return;
    }

    const code = url.searchParams.get('code');
    const issuer = url.searchParams.get('iss') ?? undefined;
    const valid =
      !!code &&
      code.length <= 8192 &&
      url.searchParams.getAll('code').length === 1 &&
      url.searchParams.getAll('iss').length <= 1 &&
      !url.searchParams.has('error');
    res.writeHead(valid ? 200 : 400, {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
      'Referrer-Policy': 'no-referrer',
      Connection: 'close',
    });
    res.end(valid ? 'Sign-in received. Return to Jian.' : 'Sign-in failed. Return to Jian.');
    if (valid && returnedState) finish({ code, state: returnedState, issuer });
    else finish(new Error(rejected));
  });

  await new Promise<void>((ready, failed) => {
    server.once('error', failed);
    server.listen(0, host, () => {
      server.off('error', failed);
      ready();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not open the Desktop authorization callback.');
  }
  expected = new URL(`http://${host}:${address.port}${pathname}`);
  const abort = () => {
    finish(
      signal.reason?.name === 'TimeoutError' || !(signal.reason instanceof Error)
        ? new Error(interrupted)
        : signal.reason,
    );
    server.closeAllConnections();
  };
  signal.addEventListener('abort', abort, { once: true });
  server.on('error', () => finish(new Error('The Desktop authorization callback is unavailable.')));
  if (signal.aborted) abort();

  function finish(value: { code: string; state: string; issuer?: string } | Error) {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', abort);
    server.close();
    server.closeIdleConnections();
    complete?.(value);
  }

  return { redirectUri: expected.href, result };
}
