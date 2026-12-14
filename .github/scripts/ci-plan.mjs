import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const areas = ['quality', 'gateway', 'desktop', 'storybook', 'ui', 'triage'];
const nodeAreas = ['quality', 'gateway', 'desktop', 'storybook', 'ui'];

// Test the active Jian stack and the shared libraries it consumes.
export function plan(paths, full = false) {
  const result = Object.fromEntries(areas.map((name) => [name, full]));
  const enable = (...names) => {
    for (const name of names) result[name] = true;
  };
  for (const path of paths) {
    if (
      path === '.github/workflows/ci.yml' ||
      /^\.github\/scripts\/ci-plan(?:\.test)?\.mjs$/.test(path)
    )
      enable(...areas);
    else if (
      /^\.github\/(?:scripts\/(?:issue|translate)-|workflows\/(?:issue-triage|translate(?:-pr-signal)?)\.yml|issue-triage\.md)/.test(
        path,
      )
    )
      enable('triage');
    else if (
      path === '.github/workflows/pr-size-label.yml' ||
      path === '.github/scripts/pr-size-label.test.mjs'
    )
      enable('quality');
    else if (path.startsWith('docs/releases/') || path === 'scripts/changelog.mjs')
      enable('quality');
    else if (/\.md$/.test(path)) continue;
    else if (/^apps\/jian-gateway\/tests\//.test(path)) enable('quality', 'gateway');
    else if (path.startsWith('packages/protocol/'))
      enable('quality', 'gateway', 'desktop', 'storybook');
    else if (path.startsWith('apps/jian-gateway/')) enable('quality', 'gateway', 'desktop');
    else if (
      /^apps\/jian\/(?:src\/renderer\/|\.storybook\/|vitest\.|package\.json$|tsconfig)/.test(path)
    )
      enable('quality', 'desktop', 'storybook');
    else if (path.startsWith('apps/jian/')) enable('quality', 'desktop');
    else if (/^packages\/(?:ui|contracts|sdk)\//.test(path))
      enable('quality', 'desktop', 'storybook', 'ui');
    else if (
      /^apps\/(?:gateway|desktop|web|remote-control)\//.test(path) ||
      path.startsWith('packages/remote-core/') ||
      /^(Cargo\.(toml|lock)|rust-toolchain(?:\.toml)?)$/.test(path)
    )
      continue;
    else if (path.startsWith('.github/')) continue;
    else if (
      /^(package\.json|pnpm-[^/]+|tsconfig[^/]*|biome\.jsonc?|\.npmrc)$/.test(path) ||
      path.startsWith('scripts/') ||
      path.startsWith('.husky/')
    )
      enable(...nodeAreas);
    else enable(...areas);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    CI_BASE: base,
    CI_HEAD: head,
    CI_PR: pr,
    CI_FULL: full,
    CI_PASSED: passed,
    GITHUB_OUTPUT: output,
  } = process.env;
  let selected;
  try {
    // This very commit already passed: nothing is selected, a full run included.
    if (passed === 'true') selected = plan([]);
    else if (
      full === 'true' ||
      !/^[a-f0-9]{40}$/.test(base ?? '') ||
      /^0+$/.test(base) ||
      !/^[a-f0-9]{40}$/.test(head ?? '')
    )
      selected = plan([], true);
    else {
      if (pr !== 'true') execFileSync('git', ['merge-base', '--is-ancestor', base, head]);
      const range = `${base}${pr === 'true' ? '...' : '..'}${head}`;
      const paths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', range], {
        encoding: 'utf8',
      })
        .split('\0')
        .filter(Boolean);
      selected = plan(paths);
    }
  } catch {
    selected = plan([], true);
  }
  const lines = Object.entries(selected)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  if (output) appendFileSync(output, `${lines}\n`);
  process.stdout.write(`${lines}\n`);
}
