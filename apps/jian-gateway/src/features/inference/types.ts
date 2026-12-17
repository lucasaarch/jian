import { z } from 'zod';
import { turnReasoningEffort } from '#gateway/schema.js';
import type { ChatProvider } from '../models/contracts.js';

export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
export const reasoningEffortSchema = z.enum(turnReasoningEffort.enumValues);

export type InferenceContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image' | 'file';
      data: string;
      mediaType: string;
      filename?: string;
      transcript?: string;
    }
  | InferenceToolCall
  | InferenceToolResult;

export type InferenceToolCall = {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
};
export type InferenceToolResult = {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError?: boolean;
};
export type InferenceTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export interface InferenceMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | InferenceContentPart[];
  /** Database sequence used by conversation compaction; stripped before provider conversion. */
  contextSequence?: number;
  /** Presentation category for context estimates; stripped before provider conversion. */
  contextKind?: 'tools';
}

export interface InferenceInput {
  tenantId: string;
  provider: ChatProvider;
  accountId?: string;
  modelId: string;
  messages: InferenceMessage[];
  abortSignal?: AbortSignal;
  /** Durable callers set zero and schedule retries from their saved checkpoint. */
  maxRetries?: number;
  reasoningEffort?: ReasoningEffort;
  fast?: boolean;
  /** Stable conversation key used by providers that expose prompt-cache routing. */
  promptCacheKey?: string;
  maxOutputTokens?: number;
  temperature?: number;
  tools?: InferenceTool[];
  /** System-prompt text contributed by available skill workflows. */
  contextSkillInstructions?: string;
  /** Recalled agent memories embedded in the system prompt. */
  contextMemoryInstructions?: string;
}

export type InferenceTitleInput = Pick<
  InferenceInput,
  'tenantId' | 'provider' | 'accountId' | 'modelId' | 'messages'
> & { abortSignal?: AbortSignal };

export interface ContextTokenBreakdown {
  conversation: number;
  tools: number;
  skills: number;
  memories: number;
  instructions: number;
  other: number;
}

export interface InferenceUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  contextInputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  costUsd: number | null;
  contextBreakdown?: ContextTokenBreakdown;
}

export type InferenceEvent =
  | InferenceToolCall
  | { type: 'text-delta'; text: string }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'usage'; usage: InferenceUsage }
  | { type: 'finish'; reason: string };

export interface InferenceAccountSelection {
  id: string;
  provider: ChatProvider;
  mode: 'api' | 'subscription';
}

export interface InferenceModelSelection extends InferenceAccountSelection {
  baseUrl: string | null;
}

export class InferenceRequestError extends Error {}
