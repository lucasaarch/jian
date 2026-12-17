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
  'deploy',
  target,
);

// These files are not loaded at runtime and their symlinked paths exhaust macOS codesign's file limit.
await removeDevelopmentFiles(join(target, 'node_modules', '.pnpm'));
