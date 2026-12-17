/**
 * Define the contract advertised to a model and prepare an invocation from the
 * same schema. Feature tools either run in the Gateway or describe an Inspector
 * command that the Desktop executes. A prepared invocation performs no work
 * until the turn worker authorizes it and persists its start.
 */
import { z } from 'zod';
import type { BrowserCommand } from '#gateway/features/browser/protocol.js';
import type { ConversationSource } from '#gateway/features/conversations/protocol.js';
import type { ConversationScope } from '#gateway/features/conversations/turn-state.js';
import type { InferenceTool } from '#gateway/features/inference/types.js';

export type ToolContext = ConversationScope & {
  signal: AbortSignal;
  sources?: ConversationSource;
  cloudAccess?(): Promise<string | undefined>;
};

export type RuntimeTool = {
  spec: InferenceTool;
  prepare(input: unknown): PreparedTool | { invalidArguments: string };
};

type PreparedTool = { input: unknown; requiresAuthorization: boolean } & (
  | { execute(context: ToolExecutionContext): Promise<unknown> | unknown }
  | { browserCommand(): BrowserCommand }
);

/** Mutating tools can bind an artifact or worker to the durable call that requested it. */
export type ToolExecutionContext = ToolContext & {
  runId: string;
  ownerId: string;
  toolId: string;
  remainingPreviewBytes?: number;
  authorizeNestedTool?: (tool: {
    name: string;
    input: unknown;
    description: string;
    observations?: unknown[];
  }) => Promise<boolean>;
  /** Tools advertised for this turn, used by the sandbox's on-demand discovery. */
  availableTools?: readonly RuntimeTool[];
};

type Implementation<Input> =
  | ((context: ToolExecutionContext, input: Input) => Promise<unknown> | unknown)
  | { browser(input: Input): BrowserCommand };

export function defineTool<S extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  protection: boolean | ((input: z.output<S>) => boolean),
  implementation: Implementation<z.output<S>>,
): RuntimeTool {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, {
    io: 'input',
  });
  return {
    spec: { name, description, inputSchema },
    prepare(input) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        const fields = parsed.error.issues.slice(0, 5).map((issue) => {
          const path = issue.path.map(String).join('.').slice(0, 160) || 'arguments';
          return `${path}: ${issue.message.slice(0, 240)}`;
        });
        return { invalidArguments: `Invalid tool arguments. ${fields.join('; ')}` };
      }

      const requiresAuthorization =
        typeof protection === 'function' ? protection(parsed.data) : protection;
      const invocation = { input: parsed.data, requiresAuthorization };
      return typeof implementation === 'function'
        ? {
            ...invocation,
            execute: (context) => implementation(context, parsed.data),
          }
        : {
            ...invocation,
            browserCommand: () => implementation.browser(parsed.data),
          };
    },
  };
}

export const utilityTools = [
  defineTool(
    'text_length',
    'Count Unicode characters in a string.',
    z.strictObject({ text: z.string().max(20_000) }),
    false,
    (_context, { text }) => ({ length: Array.from(text).length }),
  ),
];
