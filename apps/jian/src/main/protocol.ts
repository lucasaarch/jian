import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { net, protocol } from 'electron';
import { APP_URL } from '../shared/desktop';
import type { LocalGateway } from './local-gateway';

const scheme = new URL(APP_URL).protocol.slice(0, -1);

const gatewayPaths = [
  /^\/health$/,
  /^\/v1\/agents(?:\/[^/]+)?$/,
  /^\/v1\/providers(?:\/[^/]+(?:\/(?:reconnect|activate))?)?$/,
  /^\/v1\/providers\/openai\/device-login(?:\/[^/]+)?$/,
  /^\/v1\/llm\/(?:models|usage|chat)$/,
  /^\/v1\/llm\/agents\/[^/]+\/(?:chat(?:\/stream)?|conversations(?:\/[^/]+)?)$/,
];

/** Electron requires scheme privileges to be declared before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ]);
}

export function registerAppProtocol(gateway: LocalGateway, renderer: string): void {
  protocol.handle(scheme, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app') return new Response(null, { status: 404 });
    if (url.pathname === '/health' || url.pathname.startsWith('/v1/')) {
      if (!gatewayPaths.some((path) => path.test(url.pathname))) {
        return new Response(null, { status: 404 });
      }
      if (!gateway.address)
        return Response.json({ error: 'The local gateway is unavailable.' }, { status: 503 });
      try {
        const headers = new Headers({ authorization: `Bearer ${gateway.token}` });
        const contentType = request.headers.get('content-type');
        if (contentType) headers.set('content-type', contentType);
        const upstream = await fetch(gateway.address + url.pathname + url.search, {
          method: request.method,
          headers,
          signal: request.signal,
          redirect: 'error',
          ...(request.body ? { body: request.body, duplex: 'half' as const } : {}),
        });
        return new Response(upstream.body, {
          status: upstream.status,
          headers: {
            'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
            'cache-control': 'no-store',
          },
        });
      } catch {
        return Response.json({ error: 'The local gateway did not respond.' }, { status: 503 });
      }
    }

    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const development = process.env.ELECTRON_RENDERER_URL;
    if (development) return net.fetch(development.replace(/\/$/, '') + url.pathname + url.search);
    const file = resolve(
      renderer,
      `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`,
    );
    if (!file.startsWith(renderer + sep)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}
