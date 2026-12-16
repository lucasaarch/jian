/** Provider HTTP adapters enforce deadlines, body limits, redirect handling, and cloud DNS safety. */
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';

const maxJsonResponseBytes = 8 * 1024 * 1024;
const maxStreamResponseBytes = 32 * 1024 * 1024;

export async function providerJson(
  url: URL,
  options: RequestInit = {},
  publicAddressOnly = false,
): Promise<unknown> {
  const deadline = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  const response = await providerFetch(url, { ...options, signal }, publicAddressOnly);

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderResponseError(response.status);
  }

  if (!response.body) throw new Error('The provider returned an empty response.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      bytes += value.byteLength;
      if (bytes > maxJsonResponseBytes) {
        await reader.cancel();
        throw new Error('The provider response exceeded its byte limit.');
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

/**
 * Fetch a provider response without following redirects. Cloud compatible-provider
 * endpoints are resolved once, checked against private ranges, and pinned for the
 * request so DNS cannot change between validation and connection.
 */
export async function providerFetch(
  input: RequestInfo | URL,
  options: RequestInit = {},
  publicAddressOnly = false,
): Promise<Response> {
  const request = input instanceof Request ? input : undefined;
  const url = request
    ? new URL(request.url)
    : input instanceof URL
      ? input
      : new URL(input.toString());
  const signal = options.signal ?? request?.signal ?? AbortSignal.timeout(120_000);
  const init: RequestInit = request
    ? {
        method: request.method,
        headers: request.headers,
        body: request.body,
        ...options,
        signal,
      }
    : { ...options, signal };
  const response = publicAddressOnly
    ? await publicProviderRequest(url, init, signal)
    : await fetch(input, { ...options, redirect: 'error', signal });

  if (!response.body) return response;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        responseBytes += chunk.byteLength;
        if (responseBytes > maxStreamResponseBytes) {
          throw new Error('The provider response exceeded its byte limit.');
        }
        controller.enqueue(chunk);
      },
    }),
  );
  let responseBytes = 0;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export class ProviderResponseError extends Error {
  constructor(readonly status: number) {
    super(`Provider returned HTTP ${status}.`);
  }
}

const blockedAddresses = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  blockedAddresses.addSubnet(address, prefix);
}
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  blockedAddresses.addSubnet(address, prefix, 'ipv6');
}
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

/**
 * Cloud compatible providers use public HTTPS. Validate the IP before dialing and hand
 * that exact address to the connector, while TLS still verifies the requested hostname.
 */
async function publicProviderRequest(url: URL, options: RequestInit, signal: AbortSignal) {
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Cloud provider URLs require public HTTPS.');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  const addresses = family
    ? [{ address: hostname, family }]
    : await lookup(hostname, { all: true });
  signal.throwIfAborted();
  const destination = addresses.find(({ address, family }) =>
    family === 4
      ? !blockedAddresses.check(address, 'ipv4')
      : globalIpv6.check(address, 'ipv6') && !blockedAddresses.check(address, 'ipv6'),
  );
  if (!destination) throw new Error('Cloud provider URLs require a public address.');

  return new Promise<Response>((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(options.headers));
    const upstream = request(
      url,
      {
        method: options.method ?? 'GET',
        signal,
        headers,
        family: destination.family,
        lookup: (_hostname, _options, callback) =>
          callback(null, destination.address, destination.family),
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 502;
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) responseHeaders.append(name, item);
          } else if (value) {
            responseHeaders.set(name, value);
          }
        }
        const body = [204, 205, 304].includes(status)
          ? null
          : (Readable.toWeb(response) as ReadableStream<Uint8Array>);
        if (body === null) response.resume();
        resolve(
          new Response(body, {
            status,
            statusText: response.statusMessage,
            headers: responseHeaders,
          }),
        );
      },
    );
    upstream.once('error', reject);

    const body = options.body;
    if (body === undefined || body === null) {
      upstream.end();
    } else if (typeof body === 'string' || body instanceof Uint8Array) {
      upstream.end(body);
    } else if (body instanceof URLSearchParams) {
      upstream.end(body.toString());
    } else if (body instanceof ArrayBuffer) {
      upstream.end(Buffer.from(body));
    } else if (body instanceof Blob) {
      void body
        .arrayBuffer()
        .then((bytes) => upstream.end(Buffer.from(bytes)))
        .catch(reject);
    } else if (body instanceof ReadableStream) {
      // Node's web stream types differ from TypeScript's DOM stream types despite sharing
      // the same runtime object.
      Readable.fromWeb(body as unknown as import('node:stream/web').ReadableStream).pipe(upstream);
    } else {
      upstream.destroy(new Error('The provider request body is not supported.'));
      reject(new Error('The provider request body is not supported.'));
    }
  });
}
