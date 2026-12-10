import type { LlmToolSpec } from '../llm/ports.js';

export const runtimeToolNames = ['text_length'] as const;
export type RuntimeToolName = (typeof runtimeToolNames)[number];

const MAX_TOOL_TEXT_LENGTH = 16_000;
type ToolOutput = { characters: number } | { error: string };
type RuntimeTool = { spec: LlmToolSpec; execute(input: unknown): ToolOutput };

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
