import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const releaseUrl = 'https://github.com/lucasaarch/jian/releases/download';

export function createUpdaterManifest({ assetsDirectory, version, tag, notesPath, publishedAt }) {
  if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match version ${version}.`);

  const files = readdirSync(assetsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  const findBundle = (suffix, label) => {
    const matches = files.filter((file) => file.endsWith(suffix));
    if (matches.length !== 1) {
      throw new Error(
        `Expected one ${label} updater bundle ending in ${suffix}; found ${matches.length}.`,
      );
    }

    const file = matches[0];
    const signaturePath = join(assetsDirectory, `${file}.sig`);
    if (!existsSync(signaturePath)) throw new Error(`Missing signature for ${file}.`);
    const signature = readFileSync(signaturePath, 'utf8').trim();
    if (!signature) throw new Error(`Empty signature for ${file}.`);

    return {
      signature,
      url: `${releaseUrl}/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`,
    };
  };

  const mac = findBundle('.app.tar.gz', 'macOS');
  const windows = findBundle('-setup.exe', 'Windows NSIS');
  const appImage = findBundle('.AppImage', 'Linux AppImage');
  const deb = findBundle('.deb', 'Linux Debian');
  const notes = notesPath ? readFileSync(notesPath, 'utf8').trim() : '';
  if (!notes && (notesPath || !version.includes('-'))) throw new Error('Release notes are empty.');

  return {
    version,
    notes,
    pub_date: publishedAt.toISOString(),
    platforms: {
      'darwin-aarch64-app': mac,
      'darwin-x86_64-app': mac,
      'windows-x86_64-nsis': windows,
      'linux-x86_64-appimage': appImage,
      'linux-x86_64-deb': deb,
    },
  };
}

function main() {
  const [assetsDirectory, version, tag, notesPath] = process.argv.slice(2);
  if (!assetsDirectory || !version || !tag) {
    throw new Error('Usage: node scripts/updater-manifest.mjs <assets> <version> <tag> [notes]');
  }

  const manifest = createUpdaterManifest({
    assetsDirectory,
    version,
    tag,
    notesPath,
    publishedAt: new Date(),
  });
  writeFileSync(join(assetsDirectory, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
