/**
 * Provider JSON requests have a deadline and a decoded body limit. Fixed vendor endpoints
 * and user-configured endpoints both reject redirects, so a provider credential cannot be
 * passed to another origin by a redirect.
 */
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';

const maxResponseBytes = 8 * 1024 * 1024;

export async function providerJson(
  url: URL,
  options: RequestInit = {},
  publicAddressOnly = false,
): Promise<unknown> {
  const deadline = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  const response = publicAddressOnly
    ? await publicCatalogRequest(url, options.headers, signal)
    : await fetch(url, { ...options, redirect: 'error', signal });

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
      if (bytes > maxResponseBytes) {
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
async function publicCatalogRequest(
  url: URL,
  headers: HeadersInit | undefined,
  signal: AbortSignal,
) {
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
    const upstream = request(
      url,
      {
        signal,
        headers: Object.fromEntries(new Headers(headers)),
        family: destination.family,
        lookup: (_hostname, _options, callback) =>
          callback(null, destination.address, destination.family),
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 502;
        if (status < 200 || status >= 300) {
          response.destroy();
          reject(new ProviderResponseError(status));
          return;
        }
        if (status === 204 || status === 205) {
          response.resume();
          reject(new Error('The provider returned an empty response.'));
          return;
        }
        resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status }));
      },
    );
    upstream.once('error', reject);
    upstream.end();
  });
}
