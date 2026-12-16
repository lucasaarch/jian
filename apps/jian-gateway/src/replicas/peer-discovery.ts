/**
 * Advertises the addresses opened by this HTTP listener and identifies peers before
 * any request credentials are sent. Probes are bounded and try all advertised routes.
 */
import { randomBytes } from 'node:crypto';
import { type AddressInfo, isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';

export const PEER_CHALLENGE_HEADER = 'x-jian-replica-challenge';
export const PEER_PROOF_HEADER = 'x-jian-replica-proof';

const PEER_PROBE_TIMEOUT_MS = 1_000;

/**
 * Use the assigned port and addresses of this listener. A wildcard can cover both
 * a Docker bridge and a multi-host overlay. Advertise each interface peers can share.
 */
export function listenerOrigins(listener: AddressInfo | string | null) {
  if (!listener || typeof listener === 'string') return [];

  const { address, port } = listener;
  const wildcard = address === '0.0.0.0' || address === '::';
  const addresses = wildcard
    ? Object.values(networkInterfaces())
        .flatMap((entries) => entries ?? [])
        .filter((entry) => !entry.internal && (address === '::' || entry.family === 'IPv4'))
        .filter((entry) => entry.family === 'IPv4' || entry.scopeid === 0)
        .map((entry) => entry.address)
    : [address];

  return [...new Set(addresses)].map((ip) => `http://${isIPv6(ip) ? `[${ip}]` : ip}:${port}`);
}

/**
 * A peer address may be unreachable or may now belong to another process. Verify the
 * signed challenge response before forwarding a user's authorization header or body.
 */
export async function resolvePeerOrigin(
  origins: readonly string[],
  expectedProof: (challenge: string) => string,
) {
  const challenge = randomBytes(16).toString('hex');
  const proof = expectedProof(challenge);
  const pending = new AbortController();
  const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(PEER_PROBE_TIMEOUT_MS)]);

  try {
    return await Promise.any(
      origins.map(async (origin) => {
        const response = await fetch(new URL('/health', origin), {
          method: 'HEAD',
          headers: { [PEER_CHALLENGE_HEADER]: challenge },
          redirect: 'error',
          signal,
        });
        if (!response.ok || response.headers.get(PEER_PROOF_HEADER) !== proof) {
          throw new Error('The advertised address did not identify the gateway replica.');
        }
        return origin;
      }),
    );
  } finally {
    pending.abort();
  }
}
