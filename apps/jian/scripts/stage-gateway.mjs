import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../.gateway/', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const run = (...args) =>
  execFileSync('pnpm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
await rm(target, { recursive: true, force: true });
run('--filter', '@jian/jian-gateway', 'build');
// The shared-lockfile deploy installs in the target directory without changing the dev workspace.
run(
  '--filter',
  '@jian/jian-gateway',
  '--prod',
  '--config.inject-workspace-packages=true',
  'deploy',
  target,
);
