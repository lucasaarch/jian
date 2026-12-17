import { execFileSync } from 'node:child_process';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../.gateway/', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const run = (...args) =>
  execFileSync('pnpm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

async function removeDevelopmentFiles(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);

    if (entry.isSymbolicLink()) continue;

    if (entry.isDirectory()) {
      if (entry.name === '.bin') {
        await rm(path, { recursive: true, force: true });
        continue;
      }

      await removeDevelopmentFiles(path);
      continue;
    }

    if (/\.(?:map|d\.[cm]?ts)$/.test(entry.name)) {
      await rm(path);
    }
  }
}

await rm(target, { recursive: true, force: true });
run('--filter', '@jian/gateway', 'build');
// The shared-lockfile deploy installs in the target directory without changing the dev workspace.
run(
  '--filter',
  '@jian/gateway',
  '--prod',
  '--config.inject-workspace-packages=true',
  '--config.node-linker=hoisted',
  'deploy',
  target,
);

// Installers can materialize pnpm's directory links as regular folders, breaking package lookup.
// Hoisted deploy gives the packaged gateway real directories with runtime dependencies beside them.
// Runtime never calls package binaries, so remove shims and development-only maps and declarations.
await removeDevelopmentFiles(join(target, 'node_modules'));
