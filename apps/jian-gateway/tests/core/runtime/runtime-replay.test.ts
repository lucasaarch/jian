import { expect, it } from 'vitest';
import { replayRuntimeScenario } from '../../../bench/runtime-replay.js';

it('checks outcomes and reports replay costs without transcript contents', async () => {
  const multi = await replayRuntimeScenario('multi-tool');
  expect(multi).toMatchObject({ completed: true, inferenceCalls: 3 });
  const long = await replayRuntimeScenario('long-chat');
  const baseline = await replayRuntimeScenario('long-chat', { budget: false });
  const large = await replayRuntimeScenario('large-tool-result');
  expect(long.completed && large.completed).toBe(true);
  expect(long.inferenceCalls).toBe(2);
  expect(long.inputTokens).toBeLessThan(baseline.inputTokens ?? 0);
  expect(long.inputTokens).toBeLessThan(2 * (5_000 - 1_024));
  expect(JSON.stringify([long, multi, large])).not.toMatch(
    /PRIVATE_FIXTURE_ROW|Decision retained|25 matching rows/,
  );
});
