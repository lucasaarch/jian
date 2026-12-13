import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../workflows/pr-size-label.yml', import.meta.url), 'utf8');
const source = workflow.split('          script: |\n')[1].replace(/^ {12}/gm, '');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = new AsyncFunction('github', 'context', source);
const original = {
  state: 'open',
  base: { ref: 'main', repo: { full_name: 'owner/jian' } },
  head: { sha: 'current', repo: { full_name: 'contributor/jian' } },
  additions: 400,
  deletions: 100,
};
const signal = {
  event: 'pull_request',
  head_repository: { full_name: 'contributor/jian' },
  head_branch: 'feature',
  head_sha: 'current',
  pull_requests: [{ number: 42 }],
};

function fixture() {
  const writes = [];
  const github = {
    rest: {
      pulls: {
        get: async ({ pull_number }) => {
          assert.equal(pull_number, 42);
          return { data: original };
        },
        list: () => {},
      },
      issues: {
        listLabelsOnIssue: () => {},
        getLabel: async () => {},
        addLabels: async ({ labels }) => writes.push(labels),
        removeLabel: async ({ name }) => writes.push(name),
      },
    },
    async paginate(handler, params) {
      if (handler === this.rest.pulls.list) {
        assert.equal(params.head, 'contributor:feature');
        return [{ number: 42 }];
      }
      return [{ name: 'bug' }, { name: 'size: S' }];
    },
  };
  return { github, writes };
}

test('labels the exact completed PR from its metadata, including fork payload fallback', async () => {
  for (const pull_requests of [signal.pull_requests, []]) {
    const { github, writes } = fixture();
    await run(github, {
      repo: { owner: 'owner', repo: 'jian' },
      eventName: 'workflow_run',
      payload: { workflow_run: { ...signal, pull_requests } },
    });
    assert.deepEqual(writes, [['size: L'], 'size: S']);
  }
});

test('does not label a newer PR head from a stale run', async () => {
  const { github, writes } = fixture();
  await run(github, {
    repo: { owner: 'owner', repo: 'jian' },
    eventName: 'workflow_run',
    payload: { workflow_run: { ...signal, head_sha: 'older' } },
  });
  assert.deepEqual(writes, []);
});

test('manual repair validates the PR number and does not need a completed workflow', async () => {
  const { github, writes } = fixture();
  const context = { repo: { owner: 'owner', repo: 'jian' }, eventName: 'workflow_dispatch' };
  await assert.rejects(run(github, { ...context, payload: { inputs: { pr_number: 0 } } }));
  await run(github, { ...context, payload: { inputs: { pr_number: 42 } } });
  assert.deepEqual(writes, [['size: L'], 'size: S']);
});
