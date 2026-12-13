import { LOCAL_GATEWAY_ID, LOCAL_GATEWAY_UNAVAILABLE_HEADER } from '../shared/desktop';
import { GATEWAY_CACHE_HEADER } from '../shared/gateway-cache';
import type { GatewayCacheKey, GatewayDiskCache } from './gateway-cache';
import {
  deletedGatewayCacheGroups,
  gatewayCacheGroup,
  providerCacheChanges,
} from './gateway-cache-policy';
import type { GatewayRegistry } from './gateway-registry';

const generatedImagePath = /^\/v1\/media\/images\/[0-9a-f-]{36}$/i;
const generatedAudioPath = /^\/v1\/media\/audio\/[0-9a-f-]{36}$/i;

const gatewayPaths = [
  /^\/health$/,
  /^\/v1\/catalog$/,
  /^\/v1\/workspace\/skills$/,
  /^\/v1\/agents\/[^/]+\/skills(?:\/[a-z][a-z0-9_-]{0,63})?$/,
  /^\/v1\/marketplace\/(?:catalog|preview|install)$/,
  /^\/v1\/agents(?:\/[^/]+(?:\/defaults)?)?$/,
  /^\/v1\/agents\/[^/]+\/memories(?:\/[a-z0-9_-]{1,100}(?:\/links\/[a-z0-9_-]{1,100})?)?$/,
  /^\/v1\/providers(?:\/[^/]+(?:\/(?:reconnect|activate))?)?$/,
  /^\/v1\/providers\/openai\/device-login(?:\/[^/]+)?$/,
  /^\/v1\/llm\/(?:models|image-models|usage|chat)$/,
  /^\/v1\/llm\/agents\/[^/]+\/(?:chat(?:\/stream)?|conversations(?:\/[^/]+)?)$/,
  /^\/v1\/llm\/agents\/[^/]+\/conversations\/[^/]+\/title$/,
  /^\/v1\/events$/,
  /^\/v1\/settings\/defaults$/,
  generatedImagePath,
  generatedAudioPath,
  /^\/v1\/media\/(?:transcriptions|voices)$/,
  /^\/v1\/media\/live(?:\/options|\/[0-9a-f-]{36}(?:\/audio)?)?$/,
  /^\/v1\/web-search(?:\/(?:tavily|brave))?$/,
];

const localImportPath = /^\/v1\/local\/imports\/(?:codex|claude)$/;
const localMcpPath = /^\/v1\/local\/mcp\/servers(?:\/[a-z][a-z0-9_-]{0,31})?$/;
const localPluginsPath = /^\/v1\/local\/plugins(?:\/[a-z][a-z0-9_-]{0,31})?$/;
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
  const allowed =
    gatewayPaths.some((pattern) => pattern.test(path)) ||
    (id === LOCAL_GATEWAY_ID &&
      (localImportPath.test(path) || localMcpPath.test(path) || localPluginsPath.test(path)));
  if (path.includes('\\') || !allowed) {
    return new Response(null, { status: 404 });
  }
  if (path === '/v1/events' && request.method !== 'GET') {
    return new Response(null, { status: 405, headers: { allow: 'GET' } });
  }

  const target = gateways.target(id);
  if (!target) return Response.json({ error: 'The gateway is not connected.' }, { status: 404 });
  if (!target.token) {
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
    const media = generatedImagePath.test(path)
      ? 'image'
      : generatedAudioPath.test(path)
        ? 'audio'
        : undefined;
    return gatewayResponse(upstream, body, media);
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
  media?: 'image' | 'audio',
): Response {
  return new Response(body, {
    status: upstream.status,
    headers: {
      'content-type': safeContentType(upstream.headers.get('content-type'), media),
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
    },
  });
}

function safeContentType(value: string | null, media?: 'image' | 'audio'): string {
  if (media === 'image' && value && /^image\/(png|jpeg|webp)$/i.test(value)) return value;
  if (media === 'audio' && value && /^audio\/(mpeg|wav)$/i.test(value)) return value;
  // A remote response shares the app scheme, so it must never become executable app content.
  return value &&
    /^(application\/(?:json|problem\+json)|text\/(?:event-stream|plain))(?:\s*;|$)/i.test(value)
    ? value
    : 'application/octet-stream';
}
