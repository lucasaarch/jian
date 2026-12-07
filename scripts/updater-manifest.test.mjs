import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUpdaterManifest } from './updater-manifest.mjs';

function fixture(t, { missingSignature } = {}) {
  const assetsDirectory = mkdtempSync(join(tmpdir(), 'jian-updater-manifest-'));
  t.after(() => rmSync(assetsDirectory, { recursive: true, force: true }));

  for (const file of ['Jian.app.tar.gz', 'Jian-setup.exe', 'Jian.AppImage', 'Jian.deb']) {
    writeFileSync(join(assetsDirectory, file), 'bundle');
    if (file !== missingSignature)
      writeFileSync(join(assetsDirectory, `${file}.sig`), `signature:${file}`);
  }

  const notesPath = join(assetsDirectory, 'notes.md');
  writeFileSync(notesPath, 'Release notes.');

  return {
    assetsDirectory,
    version: '1.2.3',
    tag: 'v1.2.3',
    notesPath,
    publishedAt: new Date('2026-12-04T11:00:00.000Z'),
  };
}

test('manifest maps each installer type to its signed release asset', (t) => {
  const manifest = createUpdaterManifest(fixture(t));

  assert.equal(manifest.version, '1.2.3');
  assert.equal(manifest.notes, 'Release notes.');
  assert.equal(manifest.pub_date, '2026-12-04T11:00:00.000Z');
  assert.deepEqual(Object.keys(manifest.platforms), [
    'darwin-aarch64-app',
    'darwin-x86_64-app',
    'windows-x86_64-nsis',
    'linux-x86_64-appimage',
    'linux-x86_64-deb',
  ]);
  assert.deepEqual(manifest.platforms['darwin-aarch64-app'], {
    signature: 'signature:Jian.app.tar.gz',
    url: 'https://github.com/lucasaarch/jian/releases/download/v1.2.3/Jian.app.tar.gz',
  });
  assert.deepEqual(manifest.platforms['windows-x86_64-nsis'], {
    signature: 'signature:Jian-setup.exe',
    url: 'https://github.com/lucasaarch/jian/releases/download/v1.2.3/Jian-setup.exe',
  });
  assert.equal(manifest.platforms['linux-x86_64-deb'].signature, 'signature:Jian.deb');
});

test('manifest generation fails if an updater signature is absent', (t) => {
  const input = fixture(t, { missingSignature: 'Jian.deb' });

  assert.throws(() => createUpdaterManifest(input), /Missing signature for Jian\.deb/);
});

test('a pre-release can publish signed updater assets before release notes exist', (t) => {
  const input = fixture(t);
  const manifest = createUpdaterManifest({
    ...input,
    version: '1.2.3-rc.1',
    tag: 'v1.2.3-rc.1',
    notesPath: undefined,
  });
  assert.equal(manifest.version, '1.2.3-rc.1');
  assert.equal(manifest.notes, '');
  assert.match(manifest.platforms['darwin-aarch64-app'].url, /\/v1\.2\.3-rc\.1\//);
  assert.throws(() => createUpdaterManifest({ ...input, notesPath: undefined }), /Release notes/);
});

test('manifest generation rejects a mismatched release tag', (t) => {
  const input = fixture(t);
  input.tag = 'v9.9.9';

  assert.throws(() => createUpdaterManifest(input), /does not match version/);
});
