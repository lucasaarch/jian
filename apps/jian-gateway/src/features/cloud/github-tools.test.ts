import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubTools } from './github-tools.js';

test('pull request reviewer operations are named, validated, and authorized writes', () => {
  for (const name of ['request_pull_request_reviewers', 'remove_pull_request_reviewers']) {
    const tool = githubTools.find((candidate) => candidate.spec.name === name);
    assert.ok(tool, `${name} is advertised`);
    assert.ok(
      (tool.spec.inputSchema as { anyOf?: unknown[] }).anyOf?.length,
      'the advertised schema requires at least one reviewer list',
    );

    const valid = tool.prepare({
      repository: 'example/project',
      number: 12,
      reviewers: ['reviewer'],
    });
    assert.ok('requiresAuthorization' in valid);
    assert.equal(valid.requiresAuthorization, true);

    const missingReviewers = tool.prepare({
      repository: 'example/project',
      number: 12,
    });
    assert.ok('invalidArguments' in missingReviewers);
    assert.match(missingReviewers.invalidArguments, /Invalid tool arguments/i);
  }
});
