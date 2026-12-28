import { mockModel } from './model.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
export const stop = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage,
  warnings: [],
});
export const call = (toolCallId: string, toolName: string, input: unknown) => ({
  content: [{ type: 'tool-call' as const, toolCallId, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
  usage,
  warnings: [],
});

/**
 * An agent that writes one file. It loads the file tools, writes, and once a later turn tells
 * it what happened, says so. The approval card is asked of the same model, as JSON.
 */
export function writer(file: string, seen: string[]) {
  return mockModel({
    doGenerate: async (options) => {
      const prompt = JSON.stringify(options.prompt);

      if (options.responseFormat?.type === 'json') {
        return stop(
          JSON.stringify({
            title: 'Write notes.txt',
            detail: 'Creates the file with one line.',
            confirmLabel: 'Write the file',
          }),
        );
      }
      if (prompt.includes('approved the action') || prompt.includes('rejected the action')) {
        seen.push(prompt);
        return stop('Done.');
      }
      if (prompt.includes('"write-1"')) return stop('Done.');
      if (!prompt.includes('"load_tools"'))
        return call('load', 'load_tools', { groups: ['files'] });
      return call('write-1', 'write_file', { path: file, content: 'hello' });
    },
  });
}

/** Simulate a pending action saved before conversation modes were retired. */
export async function pendingWrite(
  services: import('../../src/services.js').Services,
  profileId: string,
  runId: string,
  file: string,
) {
  const input = { path: file, content: 'hello' };
  const call = { toolName: 'write_file', toolCallId: 'write-1', kind: 'machine' as const };
  await services.lifecycle.claim(runId, profileId, 'worker');
  await services.lifecycle.waitForApproval(
    profileId,
    runId,
    'worker',
    {
      ...call,
      id: crypto.randomUUID(),
      title: 'Write notes.txt',
      detail: 'Creates the file with one line.',
      confirmLabel: 'Write the file',
      request: JSON.stringify(input),
      askedAt: new Date().toISOString(),
    },
    { ...call, input, state: 'pending' },
  );
}
