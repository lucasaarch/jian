import type { CompleteChat, CompleteChatCommand } from '../llm/complete-chat.js';
import type { ChatContentPart, ChatMessage, ChatUsage, LlmEvent } from '../llm/ports.js';
import { type RuntimeToolName, selectRuntimeTools } from './runtime-tools.js';
import { createUltraDelegation, delegationTool, ultraGuidance } from './ultra-delegation.js';

const MAX_MODEL_STEPS = 4;
const MAX_CALLS_PER_STEP = 16;

interface TurnResult {
  messages: ChatMessage[];
  usage: ChatUsage;
  reason: string;
}

type ToolCall = Extract<ChatContentPart, { type: 'tool-call' }>;
type ToolResult = Extract<ChatContentPart, { type: 'tool-result' }>;

function addUsage(total: ChatUsage, step: ChatUsage): ChatUsage {
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  return {
    inputTokens: add(total.inputTokens, step.inputTokens),
    outputTokens: add(total.outputTokens, step.outputTokens),
    totalTokens: add(total.totalTokens, step.totalTokens),
    cachedInputTokens: add(total.cachedInputTokens, step.cachedInputTokens),
    costUsd: add(total.costUsd, step.costUsd),
  };
}

const unknownUsage: ChatUsage = {
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  cachedInputTokens: null,
  costUsd: null,
};

export class AgentRuntime {
  constructor(private readonly completeChat: CompleteChat) {}

  async *run(
    command: CompleteChatCommand & { abortSignal?: AbortSignal },
    toolNames: readonly RuntimeToolName[] = [],
    ultra = false,
  ): AsyncGenerator<LlmEvent, TurnResult> {
    const tools = selectRuntimeTools(toolNames);
    const delegate = ultra ? createUltraDelegation(this.completeChat, command) : undefined;
    const localSpecs = Array.from(tools.values(), ({ spec }) => spec);
    if (delegate) localSpecs.push(delegationTool);
    const specs = localSpecs.length ? localSpecs : command.tools;
    const messages: ChatMessage[] = ultra
      ? [{ role: 'system', content: ultraGuidance }, ...command.messages]
      : command.messages;
    const generated: ChatMessage[] = [];
    let usage: ChatUsage | undefined;

    for (let step = 1; step <= MAX_MODEL_STEPS; step += 1) {
      command.abortSignal?.throwIfAborted();
      const parts: ChatContentPart[] = [];
      const calls: ToolCall[] = [];
      const callIds = new Set<string>();
      let reason: string | undefined;
      let stepUsage: ChatUsage | undefined;
      const stream = this.completeChat.stream({
        ...command,
        messages: generated.length ? [...messages, ...generated] : messages,
        tools: specs,
      });
      for await (const event of stream) {
        command.abortSignal?.throwIfAborted();
        switch (event.type) {
          case 'text-delta': {
            const previous = parts.at(-1);
            if (previous?.type === 'text') previous.text += event.text;
            else parts.push({ type: 'text', text: event.text });
            break;
          }
          case 'tool-call':
            if (calls.length >= MAX_CALLS_PER_STEP || callIds.has(event.toolCallId)) {
              throw new Error('The model exceeded the tool call limit or reused a call ID.');
            }
            callIds.add(event.toolCallId);
            calls.push(event);
            parts.push(event);
            break;
          case 'tool-result':
            parts.push(event);
            break;
          case 'usage':
            stepUsage = event.usage;
            continue;
          case 'finish':
            reason = event.reason;
            continue;
          default:
            continue;
        }
        yield event;
      }
      if (!reason) throw new Error('The provider ended without a finish event.');
      usage = usage ? addUsage(usage, stepUsage ?? unknownUsage) : (stepUsage ?? unknownUsage);
      usage = { ...usage, contextInputTokens: stepUsage?.inputTokens ?? null };
      generated.push({ role: 'assistant', content: parts.length ? parts : '' });
      if (reason !== 'tool-calls' || calls.length === 0 || localSpecs.length === 0) {
        return { messages: generated, usage, reason };
      }
      if (step === MAX_MODEL_STEPS) {
        // Save matching results so the next user turn can replay this conversation.
        const results = calls.map((call) =>
          resultFor(call, { error: 'The run reached its model step limit.' }, true),
        );
        generated.push({ role: 'tool', content: results });
        yield* results;
        return { messages: generated, usage, reason: 'step-limit' };
      }
      const results: ToolResult[] = [];
      for (const call of calls) {
        command.abortSignal?.throwIfAborted();
        if (delegate && call.toolName === delegationTool.name) {
          const delegated = await delegate(call.input);
          for (const workerUsage of delegated.usage) {
            usage = {
              ...addUsage(usage, workerUsage ?? unknownUsage),
              contextInputTokens: usage.contextInputTokens,
            };
          }
          const result = resultFor(call, delegated.output, 'error' in delegated.output);
          results.push(result);
          yield result;
          continue;
        }
        const output = tools.get(call.toolName)?.execute(call.input) ?? {
          error: 'Tool not available.',
        };
        const result = resultFor(call, output, 'error' in output);
        results.push(result);
        yield result;
      }
      generated.push({ role: 'tool', content: results });
    }
    throw new Error('The run ended before a model step completed.');
  }
}

function resultFor(call: ToolCall, output: unknown, isError: boolean): ToolResult {
  return {
    type: 'tool-result',
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    output,
    isError,
  };
}
