import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { diskBackedQuery } from './disk-cache';

test('restores one observed result, refreshes it and releases it on unmount', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 15_000 } },
  });
  let resolveNetwork: (value: string) => void = () => {};
  const network = new Promise<string>((resolve) => {
    resolveNetwork = resolve;
  });
  const options = {
    queryKey: ['gateway', 'local', 'agents'] as const,
    ...diskBackedQuery(async (_signal, mode) => (mode === 'disk' ? 'from disk' : network)),
  };
  const observer = new QueryObserver(client, options);
  let signalRestored: () => void = () => {};
  let signalRefreshed: () => void = () => {};
  const restored = new Promise<void>((resolve) => {
    signalRestored = resolve;
  });
  const refreshed = new Promise<void>((resolve) => {
    signalRefreshed = resolve;
  });
  const unsubscribe = observer.subscribe(({ data }) => {
    if (data === 'from disk') signalRestored();
    if (data === 'from network') signalRefreshed();
  });
  try {
    await restored;
    assert.equal(client.getQueryData(options.queryKey), 'from disk');
    resolveNetwork('from network');
    await refreshed;
    assert.equal(client.getQueryData(options.queryKey), 'from network');
    unsubscribe();
    await setTimeout(15);
    assert.equal(client.getQueryData(options.queryKey), undefined);
  } finally {
    unsubscribe();
    client.clear();
  }
});
