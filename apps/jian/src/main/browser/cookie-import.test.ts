import assert from 'node:assert/strict';
import { createCipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { cookieBelongsTo, parseSafariCookies, readChromeCookies } from './cookie-import';

const NOW = 1_800_000_000;
const CHROMIUM_EPOCH = 11_644_473_600;
const PASSWORD = 'synthetic-keychain-secret';

function chromiumStore() {
  const directory = mkdtempSync(join(tmpdir(), 'jian-cookie-test-'));
  const file = join(directory, 'Cookies');
  const database = new DatabaseSync(file);
  database.exec(`create table meta (key text, value text);
    create table cookies (host_key text, name text, value text, encrypted_value blob, path text,
      expires_utc integer, is_secure integer, is_httponly integer, samesite integer);`);
  database.prepare('insert into meta values (?, ?)').run('version', '24');

  const key = pbkdf2Sync(PASSWORD, 'saltysalt', 1003, 16, 'sha1');
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  const encrypted = Buffer.concat([
    Buffer.from('v10'),
    cipher.update(
      Buffer.concat([createHash('sha256').update('.atlas.test').digest(), Buffer.from('nova')]),
    ),
    cipher.final(),
  ]);
  const expires = BigInt(NOW + CHROMIUM_EPOCH + 3600) * 1_000_000n;
  database
    .prepare('insert into cookies values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('.atlas.test', 'session', '', encrypted, '/', expires, 1, 1, 1);
  database.close();
  return { directory, file };
}

test('imports a read-only snapshot of Chrome cookies and decrypts current values', async (t) => {
  const { directory, file } = chromiumStore();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const original = readFileSync(file);

  const cookies = await readChromeCookies(file, PASSWORD, NOW);

  assert.deepEqual(cookies, [
    {
      host: '.atlas.test',
      name: 'session',
      value: 'nova',
      path: '/',
      secure: true,
      httpOnly: true,
      expires: NOW + 3600,
      sameSite: 'lax',
    },
  ]);
  assert.equal(readFileSync(file).equals(original), true);
});

function safariStore() {
  const strings = ['.atlas.test\0', 'session\0', '/\0', 'nova\0'].map((value) =>
    Buffer.from(value),
  );
  const body = Buffer.alloc(56);
  body.writeUInt32LE(56 + Buffer.concat(strings).length, 0);
  body.writeUInt32LE(1 | 4, 8);
  let offset = 56;
  for (const [index, value] of strings.entries()) {
    body.writeUInt32LE(offset, 16 + index * 4);
    offset += value.length;
  }
  body.writeDoubleLE(NOW + 3600 - 978_307_200, 40);

  const pageHeader = Buffer.alloc(16);
  pageHeader.writeUInt32BE(0x100, 0);
  pageHeader.writeUInt32LE(1, 4);
  pageHeader.writeUInt32LE(16, 8);
  const page = Buffer.concat([pageHeader, body, ...strings]);
  const fileHeader = Buffer.alloc(12);
  fileHeader.write('cook', 0, 'latin1');
  fileHeader.writeUInt32BE(1, 4);
  fileHeader.writeUInt32BE(page.length, 8);
  return Buffer.concat([fileHeader, page]);
}

test('reads unexpired Safari cookies from its binary format', () => {
  assert.deepEqual(parseSafariCookies(safariStore(), NOW), [
    {
      host: '.atlas.test',
      name: 'session',
      path: '/',
      value: 'nova',
      secure: true,
      httpOnly: true,
      expires: NOW + 3600,
      sameSite: 'unspecified',
    },
  ]);
  assert.deepEqual(parseSafariCookies(safariStore(), NOW + 7200), []);
});

test('matches site cookies without accepting lookalike host names', () => {
  assert.equal(cookieBelongsTo('.claude.ai', 'claude.ai'), true);
  assert.equal(cookieBelongsTo('app.claude.ai', 'www.claude.ai'), true);
  assert.equal(cookieBelongsTo('.com', 'example.com'), false);
  assert.equal(cookieBelongsTo('.claude.ai', 'app.claude.ai'), true);
  assert.equal(cookieBelongsTo('co.example.co.uk', 'www.example.co.uk'), true);
  assert.equal(cookieBelongsTo('notclaude.ai', 'claude.ai'), false);
});
