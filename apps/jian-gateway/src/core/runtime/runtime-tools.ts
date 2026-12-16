import { z } from 'zod';
import type { LlmToolSpec } from '#gateway/core/llm/ports.js';

export function toolInputSchema(schema: z.ZodType) {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, { target: 'draft-7' });
  return inputSchema;
}

export const runtimeToolNames = ['text_length'] as const;
export type RuntimeToolName = (typeof runtimeToolNames)[number];

const MAX_TOOL_TEXT_LENGTH = 16_000;
type ToolOutput = Record<string, unknown>;
export interface RuntimeTool {
  spec: LlmToolSpec;
  execute(input: unknown): ToolOutput | Promise<ToolOutput>;
}

const tools: Record<RuntimeToolName, RuntimeTool> = {
  text_length: {
    spec: {
      name: 'text_length',
      description: 'Count Unicode code points in the supplied text.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', maxLength: MAX_TOOL_TEXT_LENGTH } },
        required: ['text'],
        additionalProperties: false,
      },
    },
    execute(input) {
      if (
        !input ||
        typeof input !== 'object' ||
        !('text' in input) ||
        typeof input.text !== 'string' ||
        input.text.length > MAX_TOOL_TEXT_LENGTH * 2
      ) {
        return { error: 'Provide a text string within the tool limit.' };
      }
      let characters = 0;
      for (const _character of input.text) characters += 1;
      return characters > MAX_TOOL_TEXT_LENGTH
        ? { error: 'Provide a text string within the tool limit.' }
        : { characters };
    },
  },
};

export function selectRuntimeTools(names: readonly RuntimeToolName[]) {
  return new Map<string, RuntimeTool>(names.map((name) => [name, tools[name]]));
}
