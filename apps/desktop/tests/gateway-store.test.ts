import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayStore } from '../src/main/gateways/store';

let profile: string;

vi.mock('electron', () => ({
  app: { getPath: () => profile },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'keyring',
    encryptStringAsync: async (value: string) => Buffer.from(value),
    decryptStringAsync: async (value: Buffer) => ({
      result: value.toString(),
      shouldReEncrypt: false,
    }),
  },
}));

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'jian-gateways-'));
});

afterEach(async () => {
  await rm(profile, { recursive: true, force: true });
});

describe('gateway connections after an update', () => {
  it('preserves the V2 list when a 1.15 connection is saved and reopened', async () => {
    const v2Path = join(profile, 'gateways.json');
    const previous = JSON.stringify([
      { id: 'old-id', name: 'Example gateway', url: 'https://old.example', sealedToken: 'example' },
    ]);
    await writeFile(v2Path, previous);

    const store = new GatewayStore();
    await store.load();
    const added = await store.add({ url: 'https://new.example', token: 'fixture-token' });

    const reopened = new GatewayStore();
    await reopened.load();
    expect(reopened.list()).toEqual([added]);
    expect(await readFile(v2Path, 'utf8')).toBe(previous);
  });
});
