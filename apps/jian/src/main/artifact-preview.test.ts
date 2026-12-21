import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowedArtifactPreviewNavigation, isArtifactPreviewUrl } from './artifact-preview';

const preview =
  'jian://app/gateways/local/v1/agents/11111111-1111-4111-8111-111111111111/conversations/22222222-2222-4222-8222-222222222222/artifacts/33333333-3333-4333-8333-333333333333/versions/2/preview';

test('only accepts a same-app artifact preview path without query or fragment', () => {
  assert.equal(isArtifactPreviewUrl(preview), true);
  assert.equal(isArtifactPreviewUrl(`${preview}?token=secret`), false);
  assert.equal(isArtifactPreviewUrl(`${preview}#fragment`), false);
  assert.equal(isArtifactPreviewUrl(preview.replace('jian://app', 'https://example.test')), false);
  assert.equal(isArtifactPreviewUrl(preview.replace('/preview', '/document')), false);
});

test('only permits artifact preview subframe navigation initiated by the main renderer', () => {
  assert.equal(isAllowedArtifactPreviewNavigation(preview, true), true);
  assert.equal(isAllowedArtifactPreviewNavigation(preview, false), false);
  assert.equal(isAllowedArtifactPreviewNavigation('jian://app/other', true), false);
});
