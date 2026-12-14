import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { plan } from './ci-plan.mjs';

const selected = (paths) =>
  Object.entries(plan(paths))
    .filter(([, on]) => on)
    .map(([name]) => name)
    .sort();

test('workflow changes exercise every active check', () => {
  const expected = ['desktop', 'gateway', 'quality', 'storybook', 'triage', 'ui'];
  for (const path of [
    '.github/workflows/ci.yml',
    '.github/scripts/ci-plan.mjs',
    '.github/scripts/ci-plan.test.mjs',
  ]) {
    assert.deepEqual(selected([path]), expected);
  }
  assert.deepEqual(selected(['.github/scripts/issue-run.mjs']), ['triage']);
  assert.deepEqual(selected(['.github/workflows/translate-pr-signal.yml']), ['triage']);
});

test('legacy-only changes do not launch product jobs', () => {
  assert.deepEqual(
    selected([
      'apps/gateway/src/main.ts',
      'apps/desktop/package.json',
      'apps/web/Dockerfile',
      'apps/remote-control/package.json',
      'packages/remote-core/native/src/lib.rs',
    ]),
    [],
  );
});

test('the new gateway suite owns both database paths and the desktop depends on its source', () => {
  for (const path of ['apps/jian-gateway/src/main.ts', 'apps/jian-gateway/migrations/0001.sql']) {
    assert.deepEqual(selected([path]), ['desktop', 'gateway', 'quality']);
  }
  assert.deepEqual(selected(['apps/jian-gateway/tests/platform/database.integration.test.ts']), [
    'gateway',
    'quality',
  ]);
  assert.deepEqual(selected(['apps/jian/src/main/index.ts']), ['desktop', 'quality']);
  assert.deepEqual(selected(['apps/jian/.storybook/main.ts']), ['desktop', 'quality', 'storybook']);
});

test('shared dependencies, tooling and documentation select the relevant jobs', () => {
  assert.deepEqual(selected(['packages/ui/src/kit/dialog.tsx']), [
    'desktop',
    'quality',
    'storybook',
    'ui',
  ]);
  assert.deepEqual(selected(['packages/contracts/src/sessions.ts']), [
    'desktop',
    'quality',
    'storybook',
    'ui',
  ]);
  assert.deepEqual(selected(['packages/protocol/src/generated/desktop-proxy.ts']), [
    'desktop',
    'gateway',
    'quality',
    'storybook',
  ]);
  assert.deepEqual(selected(['pnpm-lock.yaml']), [
    'desktop',
    'gateway',
    'quality',
    'storybook',
    'ui',
  ]);
  assert.deepEqual(selected(['docs/releases/v1.0.0.md']), ['quality']);
  assert.deepEqual(selected(['README.md']), []);
});

test('the required check rejects failed detection and any skipped or failed selected gate', () => {
  const workflow = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  const literal = workflow
    .match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n {10}NODE/)[1]
    .replace(/^ {10}/gm, '');
  const gates = {
    quality: 'quality',
    native: 'native',
    storybook: 'storybook',
  };
  const jobs = {
    changes: {
      result: 'success',
      outputs: Object.fromEntries(Object.values(gates).map((key) => [key, 'false'])),
    },
    ...Object.fromEntries(Object.keys(gates).map((name) => [name, { result: 'skipped' }])),
  };
  const run = () =>
    spawnSync(process.execPath, ['--input-type=module'], {
      input: literal,
      env: { ...process.env, RESULTS: JSON.stringify(jobs) },
    }).status;
  assert.equal(run(), 0);
  for (const [name, flag] of Object.entries(gates)) {
    jobs.changes.outputs[flag] = 'true';
    for (const result of ['skipped', 'failure', 'cancelled']) {
      jobs[name].result = result;
      assert.notEqual(run(), 0, `${name}: ${result}`);
    }
    jobs[name].result = 'success';
    assert.equal(run(), 0, name);
    jobs.changes.outputs[flag] = 'false';
  }
  jobs.changes.result = 'failure';
  assert.notEqual(run(), 0);
});

test('a commit that already passed selects nothing, even when a full run was asked', () => {
  const script = new URL('./ci-plan.mjs', import.meta.url).pathname;
  const run = (env) => {
    const { GITHUB_OUTPUT: _ignored, ...rest } = process.env;
    const { stdout } = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { ...rest, CI_FULL: 'true', ...env },
    });
    return Object.fromEntries(
      stdout
        .trim()
        .split('\n')
        .map((line) => line.split('=')),
    );
  };
  const already = run({ CI_PASSED: 'true' });
  assert.ok(Object.values(already).length > 0);
  assert.ok(
    Object.values(already).every((on) => on === 'false'),
    JSON.stringify(already),
  );
  assert.equal(run({ CI_PASSED: '' }).gateway, 'true');
});
