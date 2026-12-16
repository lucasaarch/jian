import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@hey-api/openapi-ts';
import { renderDesktopRoutes } from './desktop-routes.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = fileURLToPath(new URL('../src/generated/', import.meta.url));
const schema = execFileSync(
  'pnpm',
  ['--filter', '@jian/gateway', 'exec', 'tsx', 'bin/openapi.ts', '--desktop-contract'],
  { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' },
);
const check = process.argv.includes('--check');
const target = check ? await mkdtemp(join(tmpdir(), 'jian-protocol-')) : output;

async function listFiles(directory) {
  return (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
}

try {
  const document = JSON.parse(schema);
  const desktopPolicy = renderDesktopRoutes(document);
  await createClient({
    input: document,
    output: target,
    plugins: ['@hey-api/typescript', '@hey-api/client-fetch', '@hey-api/sdk'],
  });

  await writeFile(join(target, 'desktop-proxy.ts'), desktopPolicy);

  if (check) {
    const files = await listFiles(target);
    const tracked = await listFiles(output);
    const current =
      files.length === tracked.length &&
      (
        await Promise.all(
          files.map(
            async (file, index) =>
              file === tracked[index] &&
              (await readFile(join(target, file), 'utf8')) ===
                (await readFile(join(output, file), 'utf8')),
          ),
        )
      ).every(Boolean);
    if (!current) {
      console.error('Protocol SDK is stale. Run pnpm protocol:generate.');
      process.exitCode = 1;
    }
  }
} finally {
  if (check) await rm(target, { recursive: true, force: true });
}
