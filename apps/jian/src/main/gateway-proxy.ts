import { artifactContentSecurityPolicy } from '@jian/protocol/artifacts';
import { desktopProxyRoutes } from '@jian/protocol/desktop-proxy';
import { LOCAL_GATEWAY_ID, LOCAL_GATEWAY_UNAVAILABLE_HEADER } from '../shared/desktop';
import { GATEWAY_CACHE_HEADER } from '../shared/gateway-cache';
import type { GatewayCacheKey, GatewayDiskCache } from './gateway-cache';
import {
  deletedGatewayCacheGroups,
  gatewayCacheGroup,
  providerCacheChanges,
} from './gateway-cache-policy';
import type { GatewayRegistry } from './gateway-registry';

const gatewayRoutes = desktopProxyRoutes.map(([method, template, scope, media]) => ({
  method,
  segments: template.map((segment) =>
    typeof segment === 'string' ? segment : new RegExp(segment[0]),
  ),
  scope,
  media,
}));
const validPath = /^[/a-zA-Z0-9_-]+$/;
const forwardedHeaders = ['accept', 'content-type', 'last-event-id'];

export async function proxyGatewayRequest(
  request: Request,
  gateways: Pick<GatewayRegistry, 'target'>,
  cache?: GatewayDiskCache,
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
  // No encoded segments or alternate separators can be reinterpreted by the upstream router.
  if (!validPath.test(path)) return new Response(null, { status: 404 });
  const requested = path.slice(1).split('/');
  const available =
    path === '/health'
      ? [
          { method: 'GET', media: null },
          { method: 'HEAD', media: null },
        ]
      : gatewayRoutes.filter(
          ({ segments, scope }) =>
            (scope === 'gateway' || id === LOCAL_GATEWAY_ID) &&
            segments.length === requested.length &&
            segments.every((segment, index) => {
              const value = requested[index];
              return (
                value && (typeof segment === 'string' ? segment === value : segment.test(value))
              );
            }),
        );
  if (!available.length) return new Response(null, { status: 404 });
  const route = available.find(({ method }) => method === request.method);
  if (!route) {
    return new Response(null, {
      status: 405,
      headers: { allow: [...new Set(available.map(({ method }) => method))].join(', ') },
    });
  }

  const target = gateways.target(id);
  if (!target) return Response.json({ error: 'The gateway is not connected.' }, { status: 404 });
  if (!target.token && !target.getToken) {
    return Response.json({ error: 'The saved gateway token is unavailable.' }, { status: 503 });
  }

  const group = gatewayCacheGroup(path);
  const cacheKey: GatewayCacheKey | undefined = group
    ? { gatewayId: id, group, path: path + url.search }
    : undefined;
  const mode = request.headers.get(GATEWAY_CACHE_HEADER);
  const revision = cache?.snapshot(id);
  if (mode === 'read' || group === 'models') {
    if (cacheKey && (request.method === 'GET' || request.method === 'HEAD')) {
      const saved = await cache
        ?.read(cacheKey, request.method === 'HEAD', revision)
        .catch(() => undefined);
      if (saved) return gatewayResponse(saved);
    }
    if (mode === 'read') return new Response(null, { status: 404 });
  }
  const warmCatalog = mode === 'warm' && path === '/v1/catalog' && request.method === 'GET';
  if (!target.address) {
    return unavailableGateway(id);
  }

  try {
    const token = target.getToken ? await target.getToken() : target.token;
    if (!token) return Response.json({ error: 'Sign in to Jian Cloud.' }, { status: 401 });
    const headers = new Headers({ authorization: `Bearer ${token}` });
    if (
      (request.method === 'POST' &&
        (/^\/v1\/llm\/agents\/[^/]+\/conversations\/stream$/.test(path) ||
          path === '/v1/media/live')) ||
      path === '/v1/projects/github/repositories'
    ) {
      const cloudAccess = await target.getCloudToken?.();
      if (cloudAccess) headers.set('x-jian-cloud-access', cloudAccess);
    }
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
    if (cache && (upstream.status === 401 || upstream.status === 403)) {
      await cache.removeGateway(id).catch(() => {});
    } else if (upstream.ok) {
      const groups =
        request.method === 'DELETE'
          ? deletedGatewayCacheGroups(path)
          : request.method === 'PATCH' && group === 'conversations'
            ? (['conversations'] as const)
            : providerCacheChanges(path, request.method);
      if (groups) await cache?.removeGroups(id, groups).catch(() => {});
    } else if (upstream.status === 404 && request.method === 'GET' && cacheKey) {
      await cache?.remove(cacheKey).catch(() => {});
    }

    const canRecord =
      cache &&
      cacheKey &&
      request.method === 'GET' &&
      upstream.status === 200 &&
      upstream.body &&
      /^application\/json\b/i.test(upstream.headers.get('content-type') ?? '') &&
      !/\bno-store\b/i.test(upstream.headers.get('cache-control') ?? '');
    const body = canRecord
      ? cache.record(cacheKey, upstream.body, signal, revision)
      : upstream.body;
    if (warmCatalog && upstream.ok) {
      await body?.pipeTo(new WritableStream(), { signal });
      const saved = cacheKey && (await cache?.read(cacheKey, true, revision));
      return new Response(null, { status: saved ? 204 : 507 });
    }
    return gatewayResponse(upstream, body, route.media ?? undefined);
  } catch {
    if (id === LOCAL_GATEWAY_ID && !request.signal.aborted) return unavailableGateway(id);
    return Response.json({ error: 'The gateway did not respond.' }, { status: 503 });
  }
}

function unavailableGateway(id: string): Response {
  const local = id === LOCAL_GATEWAY_ID;
  return Response.json(
    { error: local ? 'The local gateway is unavailable.' : 'The gateway did not respond.' },
    { status: 503, headers: local ? { [LOCAL_GATEWAY_UNAVAILABLE_HEADER]: '1' } : undefined },
  );
}

function gatewayResponse(
  upstream: Response,
  body = upstream.body,
  media?: 'image' | 'audio' | 'artifact',
): Response {
  return new Response(body, {
    status: upstream.status,
    headers: {
      'content-type': safeContentType(upstream.headers.get('content-type'), media),
      'cache-control': 'no-store',
      'content-security-policy':
        media === 'artifact'
          ? artifactContentSecurityPolicy("'self'")
          : "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      ...(media === 'artifact' ? { 'referrer-policy': 'no-referrer' } : {}),
    },
  });
}

function safeContentType(value: string | null, media?: 'image' | 'audio' | 'artifact'): string {
  if (media === 'image' && value && /^image\/(png|jpeg|webp)$/i.test(value)) return value;
  if (media === 'audio' && value && /^audio\/(mpeg|wav)$/i.test(value)) return value;
  if (media === 'artifact' && value && /^text\/html\s*(?:;|$)/i.test(value))
    return 'text/html; charset=utf-8';
  // A remote response shares the app scheme, so it must never become executable app content.
  return value &&
    /^(application\/(?:json|problem\+json)|text\/(?:event-stream|plain))(?:\s*;|$)/i.test(value)
    ? value
    : 'application/octet-stream';
}
