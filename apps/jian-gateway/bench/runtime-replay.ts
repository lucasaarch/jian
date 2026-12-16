import { CompleteChat } from '#gateway/core/llm/complete-chat.js';
import type { ChatMessage, ProviderModelGateway } from '#gateway/core/llm/ports.js';
import { AgentRuntime } from '#gateway/core/runtime/agent-runtime.js';
import {
  fixtureEvents,
  type RuntimeScenario,
  runtimeFixture,
  runtimeScenarios,
} from './runtime-fixtures.js';

interface RuntimeReplayResult {
  scenario: RuntimeScenario;
  measurement: 'fixture';
  completed: boolean;
  inferenceCalls: number;
  inputTokens: number | null;
  uncachedInputTokens: number | null;
  outputTokens: number | null;
  cacheReadInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  elapsedMs: number;
}

export async function replayRuntimeScenario(
  scenario: RuntimeScenario,
  { budget = true } = {},
): Promise<RuntimeReplayResult> {
  const fixture = runtimeFixture(scenario);
  const gateway: ProviderModelGateway = {
    listModels: async () => [],
    complete: async () => {
      throw new Error('The replay expects streaming inference.');
    },
    async *stream({ messages, tools }) {
      const events = fixtureEvents(scenario, messages);
      const inputTokens = Math.ceil(Buffer.byteLength(JSON.stringify({ messages, tools })) / 4);
      const outputTokens = Math.ceil(Buffer.byteLength(JSON.stringify(events.slice(0, -1))) / 4);
      yield {
        type: 'usage',
        usage: {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          costUsd: null,
        },
      };
      yield* events;
    },
  };
  const runtime = new AgentRuntime(new CompleteChat({ providerModelGateway: gateway }));
  const start = performance.now();
  const run = (messages: ChatMessage[], historyRunLengths?: number[]) =>
    runtime.run(
      { tenantId: 'fixture', provider: 'openai', modelId: 'fixture', messages },
      scenario === 'multi-tool' ? ['text_length'] : [],
      false,
      budget && historyRunLengths
        ? { limits: { contextWindow: 5_000, maxOutputTokens: 1_024 }, historyRunLengths }
        : undefined,
    );
  const turns = [await readTurn(run(fixture.messages, fixture.historyRunLengths))];
  const first = turns[0];
  if (scenario === 'long-chat' && first && fixture.historyRunLengths) {
    turns.push(
      await readTurn(
        run(
          [
            ...fixture.messages,
            ...first.messages,
            { role: 'user', content: 'Remind me before we print.' },
          ],
          [...fixture.historyRunLengths, 1 + first.messages.length],
        ),
      ),
    );
  }
  const measured = turns.map(({ usage }) => usage);
  const inputTokens = sumKnown(measured.map((usage) => usage.inputTokens));
  const cached = sumKnown(measured.map((usage) => usage.cachedInputTokens));
  const written = sumKnown(measured.map((usage) => usage.cacheWriteInputTokens));
  return {
    scenario,
    measurement: 'fixture',
    completed: turns.every(
      ({ reason, answer }) => reason === 'stop' && answer === fixture.expected,
    ),
    inferenceCalls: measured.reduce((sum, usage) => sum + (usage.inferenceCalls ?? 0), 0),
    inputTokens,
    uncachedInputTokens:
      inputTokens === null || cached === null || written === null
        ? null
        : inputTokens - cached - written,
    outputTokens: sumKnown(measured.map((usage) => usage.outputTokens)),
    cacheReadInputTokens: cached,
    cacheWriteInputTokens: written,
    elapsedMs: Math.round((performance.now() - start) * 1_000) / 1_000,
  };
}

async function readTurn(turn: ReturnType<AgentRuntime['run']>) {
  let answer = '';
  let event = await turn.next();
  for (; !event.done; event = await turn.next()) {
    if (event.value.type === 'text-delta') answer += event.value.text;
  }
  return { ...event.value, answer };
}

function sumKnown(counts: Array<number | null | undefined>): number | null {
  let total = 0;
  for (const count of counts) {
    if (count == null) return null;
    total += count;
  }
  return total;
}

if (import.meta.main) {
  for (const scenario of runtimeScenarios) {
    const result = await replayRuntimeScenario(scenario, {
      budget: !process.argv.includes('--baseline'),
    });
    if (!result.completed) process.exitCode = 1;
    console.log(JSON.stringify(result));
  }
}
