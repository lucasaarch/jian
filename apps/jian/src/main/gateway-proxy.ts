import { LOCAL_GATEWAY_ID } from '../shared/desktop';
import type { GatewayRegistry } from './gateway-registry';

const gatewayPaths = [
  /^\/health$/,
  /^\/v1\/catalog$/,
  /^\/v1\/agents(?:\/[^/]+)?$/,
  /^\/v1\/providers(?:\/[^/]+(?:\/(?:reconnect|activate))?)?$/,
  /^\/v1\/providers\/openai\/device-login(?:\/[^/]+)?$/,
  /^\/v1\/llm\/(?:models|usage|chat)$/,
  /^\/v1\/llm\/agents\/[^/]+\/(?:chat(?:\/stream)?|conversations(?:\/[^/]+)?)$/,
  /^\/v1\/events$/,
];

const forwardedHeaders = ['accept', 'content-type', 'last-event-id'];

export async function proxyGatewayRequest(
  request: Request,
  gateways: Pick<GatewayRegistry, 'target'>,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const { pathname } = url;
  let id = LOCAL_GATEWAY_ID;
  let path = pathname;
  if (pathname === '/gateways' || pathname.startsWith('/gateways/')) {
    const match = /^\/gateways\/([a-z0-9-]{1,64})(\/.*)$/.exec(pathname);
    if (!match?.[1] || !match[2]) return new Response(null, { status: 404 });
    id = match[1];
    path = match[2];
  } else if (pathname !== '/health' && !pathname.startsWith('/v1/')) {
    return;
  }
  if (path.includes('\\') || !gatewayPaths.some((allowed) => allowed.test(path))) {
    return new Response(null, { status: 404 });
  }
  if (path === '/v1/events' && request.method !== 'GET') {
    return new Response(null, { status: 405, headers: { allow: 'GET' } });
  }

  const target = gateways.target(id);
  if (!target) return Response.json({ error: 'The gateway is not connected.' }, { status: 404 });
  if (!target.address) {
    return Response.json({ error: 'The local gateway is unavailable.' }, { status: 503 });
  }
  if (!target.token) {
    return Response.json({ error: 'The saved gateway token is unavailable.' }, { status: 503 });
  }
  try {
    const headers = new Headers({ authorization: `Bearer ${target.token}` });
    for (const name of forwardedHeaders) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const signal = target.signal
      ? AbortSignal.any([request.signal, target.signal])
      : request.signal;
    const upstream = await fetch(target.address + path + url.search, {
      method: request.method,
      headers,
      signal,
      redirect: 'error',
      ...(request.body ? { body: request.body, duplex: 'half' as const } : {}),
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'content-type': safeContentType(upstream.headers.get('content-type')),
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
      },
    });
  } catch {
    return Response.json({ error: 'The gateway did not respond.' }, { status: 503 });
  }
}

function safeContentType(value: string | null): string {
  // A remote response shares the app scheme, so it must never become executable app content.
  return value &&
    /^(application\/(?:json|problem\+json)|text\/(?:event-stream|plain))(?:\s*;|$)/i.test(value)
    ? value
    : 'application/octet-stream';
}
