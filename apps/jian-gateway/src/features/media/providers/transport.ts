/** Media adapters use fixed provider destinations and a bounded, non-redirecting response. */
import { providerFetch } from '#gateway/features/providers/transport.js';

export function requestMedia(url: string | URL, init: RequestInit = {}) {
  const deadline = AbortSignal.timeout(120_000);
  return providerFetch(typeof url === 'string' ? new URL(url) : url, {
    ...init,
    signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
  });
}
