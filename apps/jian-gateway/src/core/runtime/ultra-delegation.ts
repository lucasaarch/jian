import type { CompleteChat, CompleteChatCommand } from '#gateway/core/llm/complete-chat.js';
import type { ChatMessage, ChatUsage, LlmToolSpec } from '#gateway/core/llm/ports.js';

const MAX_TASKS = 3;
const MAX_TASK_CHARS = 4_000;
const MAX_FINDING_CHARS = 8_000;
const WORKER_TIMEOUT_MS = 45_000;

export const delegationTool: LlmToolSpec = {
  name: 'delegate_analysis',
  description:
    'Ask up to three independent workers to analyze self-contained tasks in parallel. Workers receive only their own task and cannot call tools. Include the relevant facts in each task.',
  inputSchema: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: MAX_TASK_CHARS },
        minItems: 1,
        maxItems: MAX_TASKS,
      },
    },
    required: ['tasks'],
    additionalProperties: false,
  },
};

export const ultraGuidance =
  'Ultra mode is active. Proactively use delegate_analysis when independent lines of analysis would improve the answer. Give workers distinct, self-contained tasks. Check and synthesize their findings before answering. For straightforward requests, answer directly.';

type TurnCommand = CompleteChatCommand & { abortSignal?: AbortSignal };
type WorkerFinding = { task: string; finding: string } | { task: string; error: string };

function readTasks(input: unknown): string[] | undefined {
  if (!input || typeof input !== 'object' || !('tasks' in input)) return undefined;
  const { tasks } = input;
  if (
    !Array.isArray(tasks) ||
    tasks.length === 0 ||
    tasks.length > MAX_TASKS ||
    !tasks.every(
      (task): task is string =>
        typeof task === 'string' && task.length <= MAX_TASK_CHARS && task.trim().length > 0,
    )
  ) {
    return undefined;
  }
  const normalized = tasks.map((task) => task.trim());
  return new Set(normalized).size === normalized.length ? normalized : undefined;
}

export function createUltraDelegation(
  chat: CompleteChat,
  command: TurnCommand,
  previous: readonly ChatMessage[] = [],
) {
  const delegated = previous
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .reduce(
      (count, part) =>
        part.type === 'tool-call' && part.toolName === delegationTool.name
          ? count + (readTasks(part.input)?.length ?? 0)
          : count,
      0,
    );
  let remaining = Math.max(0, MAX_TASKS - delegated);

  async function runWorker(task: string): Promise<{ result: WorkerFinding; usage?: ChatUsage }> {
    const deadline = AbortSignal.timeout(WORKER_TIMEOUT_MS);
    const signal = command.abortSignal
      ? AbortSignal.any([command.abortSignal, deadline])
      : deadline;
    let finding = '';
    let usage: ChatUsage | undefined;
    let finished = false;
    try {
      for await (const event of chat.stream({
        tenantId: command.tenantId,
        accountId: command.accountId,
        provider: command.provider,
        modelId: command.modelId,
        reasoningEffort: command.reasoningEffort,
        fast: command.fast,
        messages: [
          {
            role: 'system',
            content:
              'Analyze the assigned task. Return concise findings and identify any uncertainty.',
          },
          { role: 'user', content: task },
        ],
        maxOutputTokens: 4_096,
        abortSignal: signal,
      })) {
        if (event.type === 'text-delta' && finding.length < MAX_FINDING_CHARS) {
          finding = (finding + event.text).slice(0, MAX_FINDING_CHARS);
        } else if (event.type === 'usage') usage = event.usage;
        else if (event.type === 'finish') finished = true;
      }
    } catch {
      command.abortSignal?.throwIfAborted();
    }
    command.abortSignal?.throwIfAborted();
    return {
      result:
        finished && finding.trim()
          ? { task, finding }
          : { task, error: 'The worker could not complete this analysis.' },
      usage,
    };
  }

  return async (input: unknown) => {
    const tasks = readTasks(input);
    if (!tasks)
      return { output: { error: 'Provide distinct, nonempty analysis tasks.' }, usage: [] };
    if (tasks.length > remaining) {
      return { output: { error: `The turn has room for ${remaining} more workers.` }, usage: [] };
    }

    remaining -= tasks.length;
    const results = await Promise.all(tasks.map((task) => runWorker(task)));
    return {
      output: { findings: results.map(({ result }) => result) },
      usage: results.map(({ usage }) => usage),
    };
  };
}
