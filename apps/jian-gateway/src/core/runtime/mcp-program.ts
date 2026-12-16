import type { LlmToolSpec } from '#gateway/core/llm/ports.js';
import type { RuntimeToolCall } from './run-progress.js';
import type { ToolCatalogSession } from './tool-catalog.js';

export interface McpProgram {
  code: string;
  tools: string[];
}

export interface McpProgramOutcome {
  output: unknown;
  isError?: boolean;
  affectedTools?: string[];
}

export interface McpProgramExecutor {
  execute(
    program: McpProgram,
    catalog: ToolCatalogSession,
    signal?: AbortSignal,
  ): Promise<McpProgramOutcome>;
}

export const mcpProgramTool: LlmToolSpec = {
  name: 'run_mcp_program',
  description:
    'Run a JavaScript function body to chain approved MCP calls, filter data, and return only the needed JSON result. Declare exact catalog IDs in tools. In the function, mcp.call(id, args) returns the tool data synchronously. Use return to send back a small result. Prefer this for large intermediate data or several calls.',
  inputSchema: {
    type: 'object',
    properties: {
      code: { type: 'string', minLength: 1, maxLength: 12_000 },
      tools: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', maxLength: 160 } },
    },
    required: ['code', 'tools'],
    additionalProperties: false,
  },
};

export function readMcpProgram(call: RuntimeToolCall): McpProgram | undefined {
  if (call.toolName !== mcpProgramTool.name || !call.input || typeof call.input !== 'object')
    return undefined;
  const { code, tools } = call.input as Record<string, unknown>;
  if (
    typeof code !== 'string' ||
    !code.trim() ||
    Buffer.byteLength(code) > 12_000 ||
    !Array.isArray(tools) ||
    tools.length < 1 ||
    tools.length > 8 ||
    !tools.every((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 160)
  )
    return undefined;
  return { code, tools: [...new Set(tools)] };
}
