import type { ContextCheckpoint } from '#gateway/core/llm/conversation-ports.js';
import type { ChatContentPart, ChatMessage, ChatUsage } from '#gateway/core/llm/ports.js';

export type RuntimeToolCall = Extract<ChatContentPart, { type: 'tool-call' }>;
export type RuntimeToolResult = Extract<ChatContentPart, { type: 'tool-result' }>;

export interface RuntimeProgress {
  nextStep: number;
  generated: ChatMessage[];
  usage: ChatUsage;
  checkpoint?: ContextCheckpoint;
  steering?: string[];
  pending?: { waiting?: boolean; calls: RuntimeToolCall[]; results: RuntimeToolResult[] };
  uncertainTools: string[];
}

export interface RunJournal {
  previous?: RuntimeProgress;
  save(progress: RuntimeProgress): Promise<void>;
}

export function uncertainToolResult(call: RuntimeToolCall): RuntimeToolResult {
  return {
    type: 'tool-result',
    toolName: call.toolName,
    toolCallId: call.toolCallId,
    isError: true,
    output: {
      error:
        'The previous execution outcome is unknown. Verify the outcome before retrying this action.',
    },
  };
}
