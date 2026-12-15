import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addressFrom } from './address';
import { loadFavicon } from './favicon';
import { BrowserPlaces } from './places';
import { BrowserTabsFile } from './tabs-file';

test('accepts web addresses, local previews and search terms, and rejects privileged URLs', () => {
  assert.equal(addressFrom('example.com/preview'), 'https://example.com/preview');
  assert.equal(addressFrom('localhost:3000/preview'), 'http://localhost:3000/preview');
  assert.equal(addressFrom('http://[::1]:3000/preview'), 'http://[::1]:3000/preview');
  assert.equal(addressFrom('preview site'), 'https://duckduckgo.com/?q=preview%20site');
  for (const address of [
    'file:///tmp/preview.html',
    'jian://app/v1/agents',
    'javascript:alert(1)',
    'https://user:password@example.com/',
  ]) {
    assert.equal(addressFrom(address), undefined, address);
  }
});

test('restores conversation tabs and agent-specific places from private files', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'jian-inspector-data-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'tabs.json');
  const tabs = new BrowserTabsFile(path);
  const kept = {
    key: 'conversation-one',
    profile: 'agent-one',
    activeId: 'tab-one',
    tabs: [{ id: 'tab-one', url: 'https://example.com/', title: 'Example' }],
  };
  const unsafe = {
    ...kept,
    key: 'conversation-two',
    tabs: [{ id: 'tab-one', url: 'jian://app/', title: 'Local app' }],
  };
  tabs.save(() => [kept, unsafe]);
  tabs.flush();
  assert.deepEqual(new BrowserTabsFile(path).read(), [kept]);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);

  const placesPath = () => join(directory, 'places.json');
  const places = new BrowserPlaces(placesPath);
  const favorite = { url: 'https://example.com/', title: 'Example' };
  places.visited('agent-one', 'https://example.com/preview', 'Preview');
  places.setFavorite('agent-one', favorite, true);
  const favicon = 'data:image/png;base64,aWNvbg==';
  places.setFavicon('agent-one', favorite.url, favicon);
  places.flush();
  const restored = new BrowserPlaces(placesPath);
  assert.deepEqual(restored.view('agent-two'), { favorites: [], recents: [] });
  assert.deepEqual(restored.view('agent-one'), {
    favorites: [{ ...favorite, favicon }],
    recents: [{ url: 'https://example.com/preview', title: 'Preview' }],
  });
  restored.clearRecents('agent-one');
  assert.deepEqual(new BrowserPlaces(placesPath).view('agent-one'), {
    favorites: [{ ...favorite, favicon }],
    recents: [],
  });
});

test('keeps favicon retrieval on web URLs and caps oversized image responses', async () => {
  const requests: string[] = [];
  const session = {
    fetch: async (url: string) => {
      requests.push(url);
      const large = url.endsWith('large.png');
      return new Response(large ? new Uint8Array(33 * 1024) : 'icon', {
        headers: { 'content-type': 'image/png' },
      });
    },
  };
  const result = await loadFavicon(
    session,
    ['jian://app/v1/agents', 'https://example.com/large.png', 'https://example.com/icon.png'],
    new AbortController().signal,
  );
  assert.deepEqual(requests, ['https://example.com/large.png', 'https://example.com/icon.png']);
  assert.equal(result, 'data:image/png;base64,aWNvbg==');
});
