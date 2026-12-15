import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../workflows/pr-size-label.yml', import.meta.url), 'utf8');
const source = workflow.split('          script: |\n')[1].replace(/^ {12}/gm, '');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = new AsyncFunction('github', 'context', source);
const repo = { owner: 'owner', repo: 'jian' };
const original = {
  number: 42,
  state: 'open',
  base: { ref: 'main', repo: { full_name: 'owner/jian' } },
  head: { sha: 'current', repo: { full_name: 'contributor/jian' } },
  additions: 400,
  deletions: 100,
};

async function label(current = original, labels = ['bug', 'size: S']) {
  const writes = [];
  const github = {
    rest: {
      pulls: {
        get: async (params) => {
          assert.deepEqual(params, { ...repo, pull_number: original.number });
          return { data: current };
        },
      },
      issues: {
        listLabelsOnIssue: () => {},
        getLabel: async () => {},
        addLabels: async (params) => writes.push(params),
        removeLabel: async (params) => writes.push(params),
      },
    },
    async paginate() {
      return labels.map((name) => ({ name }));
    },
  };
  await run(github, {
    repo,
    eventName: 'pull_request_target',
    payload: { pull_request: original },
  });
  return writes;
}

test('updates only the size label on the target repository PR for a fork', async () => {
  assert.deepEqual(await label(), [
    { ...repo, issue_number: 42, labels: ['size: L'] },
    { ...repo, issue_number: 42, name: 'size: S' },
  ]);
});

test('leaves an already correct size label alone', async () => {
  assert.deepEqual(await label(original, ['bug', 'size: L']), []);
});

test('ignores a PR that was closed, retargeted or updated after the event', async () => {
  for (const change of [
    { state: 'closed' },
    { base: { ...original.base, ref: 'release' } },
    { head: { ...original.head, sha: 'newer' } },
  ]) {
    assert.deepEqual(await label({ ...original, ...change }), []);
  }
});
