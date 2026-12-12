import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { getGatewayCacheDirectory } from './cache-directory';
import { type GatewayCacheKey, GatewayDiskCache } from './gateway-cache';

const agents = { gatewayId: 'first', group: 'agents', path: '/v1/agents' };
const otherAgents = { ...agents, gatewayId: 'second' };
const catalog = { ...agents, group: 'catalog', path: '/v1/catalog' };

async function directory(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'jian-gateway-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'cache');
}

function body(text: string): ReadableStream<Uint8Array<ArrayBuffer>> {
  const stream = new Response(text).body;
  assert.ok(stream);
  return stream;
}

async function record(cache: GatewayDiskCache, key: GatewayCacheKey, json: string): Promise<void> {
  const stream = cache.record(key, body(json), new AbortController().signal);
  assert.equal(await new Response(stream).text(), json);
}

test('uses the OS cache home and gives each profile a separate gateway cache', () => {
  const mac = { platform: 'darwin', homeDirectory: '/Users/test' } as const;
  const linux = { platform: 'linux', homeDirectory: '/home/test' } as const;
  const windows = { platform: 'win32', homeDirectory: 'C:\\Users\\test' } as const;
  const first = getGatewayCacheDirectory('/profile/first', mac);
  assert.ok(first.startsWith('/Users/test/Library/Caches/Jian/'));
  assert.equal(first, getGatewayCacheDirectory('/profile/./first', mac));
  assert.notEqual(first, getGatewayCacheDirectory('/profile/second', mac));
  assert.ok(
    getGatewayCacheDirectory('/profile/first', {
      ...linux,
      environment: { XDG_CACHE_HOME: '/cache-home' },
    }).startsWith('/cache-home/Jian/'),
  );
  assert.ok(
    getGatewayCacheDirectory('/profile/first', {
      ...linux,
      environment: { XDG_CACHE_HOME: 'relative' },
    }).startsWith('/home/test/.cache/Jian/'),
  );
  assert.ok(
    getGatewayCacheDirectory('C:\\profile\\first', {
      ...windows,
      environment: { LOCALAPPDATA: 'D:\\local' },
    }).startsWith('D:\\local\\Jian\\Cache\\'),
  );
});

test('serves completed bytes after restart, supports HEAD, and isolates gateway IDs', async (t) => {
  const root = await directory(t);
  await record(new GatewayDiskCache(root), agents, '[{"id":"first"}]');
  const restored = new GatewayDiskCache(root);
  const response = await restored.read(agents);
  assert.deepEqual(await response?.json(), [{ id: 'first' }]);
  const head = await restored.read(agents, true);
  assert.equal(head?.body, null);
  assert.equal(head?.headers.get('content-length'), '16');
  assert.equal(await restored.read(otherAgents), undefined);
});

test('skips large, interrupted, truncated and unavailable entries', async (t) => {
  const root = await directory(t);
  const cache = new GatewayDiskCache(root, { maxEntryBytes: 8 });
  await record(cache, agents, '["oversize"]');
  assert.equal(await cache.read(agents), undefined);

  const abort = new AbortController();
  const partial = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(Buffer.from('[1'));
    },
  });
  const reader = cache.record(agents, partial, abort.signal).getReader();
  assert.equal(Buffer.from((await reader.read()).value ?? []).toString(), '[1');
  abort.abort();
  await assert.rejects(reader.read(), { name: 'AbortError' });
  assert.equal(await cache.read(agents), undefined);

  await record(cache, agents, '[1]');
  const name = (await readdir(root)).find((filename) => filename.endsWith('.cache'));
  assert.ok(name);
  await truncate(join(root, name), 2);
  assert.equal(await cache.read(agents), undefined);

  const missingRoot = await directory(t);
  await writeFile(missingRoot, 'unavailable');
  const unavailable = new GatewayDiskCache(missingRoot);
  await record(unavailable, agents, '[1]');
  assert.equal(await unavailable.read(agents), undefined);
});

test('expires old entries and prunes least recently used entries within the profile budget', async (t) => {
  const root = await directory(t);
  let time = Date.now();
  const cache = new GatewayDiskCache(root, {
    now: () => time,
    maxAgeMs: 10_000,
    maxEntries: 2,
  });
  await record(cache, agents, '[1]');
  time += 1000;
  await record(cache, catalog, '[2]');
  time += 1000;
  assert.equal(await (await cache.read(agents))?.text(), '[1]');
  time += 1000;
  await record(cache, otherAgents, '[3]');
  assert.equal(await cache.read(catalog), undefined);
  assert.equal(await (await cache.read(agents))?.text(), '[1]');
  time += 10_000;
  assert.equal(await cache.read(agents), undefined);
  assert.equal(await cache.read(otherAgents), undefined);
});

test('invalidations purge only their scope and stop pre-invalidation writes', async (t) => {
  const root = await directory(t);
  const cache = new GatewayDiskCache(root);
  await record(cache, agents, '[1]');
  await record(cache, catalog, '[2]');
  await record(cache, otherAgents, '[3]');

  const revision = cache.snapshot(agents.gatewayId);
  const pending = cache.record(agents, body('[4]'), new AbortController().signal, revision);
  const reader = pending.getReader();
  assert.equal(Buffer.from((await reader.read()).value ?? []).toString(), '[4]');
  await cache.removeGroups(agents.gatewayId, [agents.group]);
  assert.equal((await reader.read()).done, true);
  assert.equal(await cache.read(agents), undefined);
  assert.equal(await (await cache.read(catalog))?.text(), '[2]');

  const late = cache.record(agents, body('[5]'), new AbortController().signal, revision);
  assert.equal(await new Response(late).text(), '[5]');
  assert.equal(await cache.read(agents), undefined);
  await record(cache, agents, '[6]');
  await cache.remove(agents);
  assert.equal(await cache.read(agents), undefined);
  assert.equal(await (await cache.read(catalog))?.text(), '[2]');
  await cache.removeGateway(agents.gatewayId);
  assert.equal(await cache.read(catalog), undefined);
  assert.equal(await (await cache.read(otherAgents))?.text(), '[3]');
});

test('recreates the cache after the OS removes its directory', async (t) => {
  const root = await directory(t);
  await mkdir(root);
  const cache = new GatewayDiskCache(root);
  await record(cache, agents, '[1]');
  await rm(root, { recursive: true });
  assert.equal(await cache.read(agents), undefined);
  await record(cache, agents, '[2]');
  assert.equal(await (await cache.read(agents))?.text(), '[2]');
});

test('discards unfinished files from a previous process', async (t) => {
  const root = await directory(t);
  const unfinished = '.part-00000000-0000-4000-8000-000000000000';
  await mkdir(root);
  await writeFile(join(root, unfinished), 'partial response');

  const cache = new GatewayDiskCache(root);
  await record(cache, agents, '[1]');
  assert.equal((await readdir(root)).includes(unfinished), false);
});

test('bounds active writers and evicts committed responses at the byte limit', async (t) => {
  const root = await directory(t);
  const cache = new GatewayDiskCache(root, { maxWriters: 1, maxBytes: 32 });
  const pending = cache.record(agents, body('["abc"]'), new AbortController().signal);
  const reader = pending.getReader();
  assert.equal((await reader.read()).done, false);
  await record(cache, catalog, '["bcd"]');
  assert.equal(await cache.read(catalog), undefined);
  assert.equal((await reader.read()).done, true);
  assert.equal(await (await cache.read(agents))?.text(), '["abc"]');

  await record(cache, catalog, '["bcd"]');
  assert.equal(await cache.read(agents), undefined);
  assert.equal(await (await cache.read(catalog))?.text(), '["bcd"]');
});

test('keeps cache files private and skips a symlink in place of an entry', async (t) => {
  if (process.platform === 'win32') return t.skip('Uses POSIX modes and file symlinks.');
  const root = await directory(t);
  const cache = new GatewayDiskCache(root);
  await record(cache, agents, '[1]');
  const [name] = await readdir(root);
  assert.ok(name);
  const entry = join(root, name);
  const outside = join(root, '..', 'outside-cache');
  assert.equal((await stat(root)).mode & 0o777, 0o700);
  assert.equal((await stat(entry)).mode & 0o777, 0o600);
  await rename(entry, outside);
  const bytes = await readFile(outside);
  await symlink(outside, entry);
  assert.equal(await cache.read(agents), undefined);
  await cache.remove(agents);
  assert.deepEqual(await readFile(outside), bytes);
});

test('keeps model catalogs across restarts and age limits, with the Jian version in the key', async (t) => {
  const root = await directory(t);
  const models = { ...agents, group: 'models', path: '/v1/llm/models?provider=openai' };
  const saved = '[{"id":"codex-fixture"}]';
  const first = new GatewayDiskCache(root, { modelCatalogVersion: '2.0.0' });
  await record(first, models, saved);
  await record(first, agents, '[{"id":"first"}]');
  const now = () => Date.now() + 30 * 24 * 60 * 60 * 1000;
  const sameVersion = new GatewayDiskCache(root, { modelCatalogVersion: '2.0.0', now });
  assert.equal(await (await sameVersion.read(models))?.text(), saved);
  assert.equal(await sameVersion.read(agents), undefined);
  const updated = new GatewayDiskCache(root, { modelCatalogVersion: '2.0.1', now });
  assert.equal(await updated.read(models), undefined);
});
