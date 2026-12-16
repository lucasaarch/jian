import { afterEach, expect, it, vi } from 'vitest';

const network = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
}));

vi.mock('node:dns/promises', () => ({ lookup: network.lookup }));
vi.mock('node:https', () => ({ request: network.request }));

import { providerFetch } from '#gateway/features/providers/transport.js';

afterEach(() => vi.clearAllMocks());

it('rejects Cloud compatible endpoints that resolve to a private address before dialing', async () => {
  network.lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4, ttl: 60 }]);

  await expect(
    providerFetch(new URL('https://model.internal/v1/chat/completions'), {}, true),
  ).rejects.toThrow('Cloud provider URLs require a public address.');
  expect(network.lookup).toHaveBeenCalledWith('model.internal', { all: true });
  expect(network.request).not.toHaveBeenCalled();
});

it('rejects plain HTTP for Cloud compatible endpoints before DNS lookup', async () => {
  await expect(
    providerFetch(new URL('http://model.example.test/v1/chat/completions'), {}, true),
  ).rejects.toThrow('Cloud provider URLs require public HTTPS.');
  expect(network.lookup).not.toHaveBeenCalled();
  expect(network.request).not.toHaveBeenCalled();
});
