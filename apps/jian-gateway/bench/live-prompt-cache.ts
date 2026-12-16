import { randomUUID } from 'node:crypto';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { generateText, type ModelMessage, type SystemModelMessage } from 'ai';
import type { ChatUsage } from '#gateway/core/llm/ports.js';
import { boundedFetch } from '#gateway/platform/http-client/bounded-fetch.js';
import { ModelMetadata } from '#gateway/platform/llm/model-metadata.js';
import { prepareCacheablePrompt } from '#gateway/platform/llm/prompt-cache.js';

async function main() {
  const provider = process.env.JIAN_BENCH_PROVIDER;
  const modelId = process.env.JIAN_BENCH_MODEL;
  const apiKey = process.env.JIAN_BENCH_API_KEY;
  if ((provider !== 'openai' && provider !== 'anthropic') || !modelId || !apiKey) {
    console.error(
      'Set JIAN_BENCH_PROVIDER (openai or anthropic), JIAN_BENCH_MODEL and JIAN_BENCH_API_KEY to run the two-request live probe.',
    );
    process.exitCode = 2;
    return;
  }

  const model =
    provider === 'anthropic'
      ? createAnthropic({ apiKey, fetch: boundedFetch })(modelId)
      : createOpenAI({ apiKey, fetch: boundedFetch }).responses(modelId);
  const metadata = new ModelMetadata();
  await metadata.load();
  const data = Array.from(
    { length: 320 },
    (_, index) =>
      `Document ${index}: synthetic entry, assigned to the review list, status complete.`,
  ).join('\n');
  const instructions: SystemModelMessage[] = [
    {
      role: 'system',
      content: `Benchmark ${randomUUID()}. The following fictional records are reference data. Answer with exactly OK.\n${data}`,
    },
  ];
  const first: ModelMessage = { role: 'user', content: 'Acknowledge the reference data.' };
  const prompts: ModelMessage[][] = [
    [first],
    [first, { role: 'assistant', content: 'OK' }, { role: 'user', content: 'Acknowledge again.' }],
  ];
  for (const [index, messages] of prompts.entries()) {
    const prompt = prepareCacheablePrompt({ provider, mode: 'api', instructions, messages });
    const start = performance.now();
    const result = await generateText({
      model,
      ...prompt,
      maxOutputTokens: 256,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(40_000),
    });
    const elapsedMs = Math.round(performance.now() - start);
    const { inputTokens, outputTokens, totalTokens, inputTokenDetails } = result.totalUsage;
    const usage: ChatUsage = {
      inputTokens: inputTokens ?? null,
      outputTokens: outputTokens ?? null,
      totalTokens: totalTokens ?? null,
      cachedInputTokens: inputTokenDetails.cacheReadTokens ?? null,
      cacheWriteInputTokens: inputTokenDetails.cacheWriteTokens ?? null,
      costUsd: null,
    };
    console.log(
      JSON.stringify({
        provider,
        modelId,
        turn: index + 1,
        outcomeMatches: result.text.trim() === 'OK',
        elapsedMs,
        ...usage,
        coldInputTokens: inputTokenDetails.noCacheTokens ?? null,
        costUsd: metadata.estimateCost(provider, modelId, usage),
      }),
    );
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch {
    console.error(
      'The live provider probe failed. Check the selected model and benchmark credentials.',
    );
    process.exitCode = 1;
  }
}
