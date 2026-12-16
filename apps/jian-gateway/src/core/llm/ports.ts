import type { ChatProviderKind as ProviderKind } from '#gateway/core/providers/provider.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[];
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mediaType: string; filename?: string }
  | { type: 'file'; data: string; mediaType: string; filename?: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | {
      type: 'tool-result';
      toolCallId: string;
      toolName: string;
      output: unknown;
      isError?: boolean;
    };

export interface LlmToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type LlmEvent =
  | { type: 'steering'; id: string; text: string }
  | { type: 'conversation'; conversationId: string }
  | { type: 'text-delta'; text: string }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | {
      type: 'tool-result';
      toolCallId: string;
      toolName: string;
      output: unknown;
      isError?: boolean;
    }
  | { type: 'usage'; usage: ChatUsage }
  | { type: 'finish'; reason: string };

export interface ChatUsage {
  inputTokens: number | null;
  contextInputTokens?: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens?: number | null;
  inferenceCalls?: number;
  costUsd: number | null;
}

export interface ModelSummary {
  id: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  reasoningEfforts?: string[];
  ultraReasoningEffort?: ProviderReasoningEffort;
  fast?: boolean;
  family?: string;
  lifecycle?: string;
  tools?: boolean;
  price?: { inputPerMillion: number; outputPerMillion: number };
}

export type RuntimeModelLimits = Pick<ModelSummary, 'contextWindow' | 'maxOutputTokens' | 'tools'>;

export interface ChatCompletion {
  provider: ProviderKind;
  modelId: string;
  text: string;
  finishReason: string;
  toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>;
  usage: ChatUsage;
}

export const reasoningEfforts = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];
export type ProviderReasoningEffort = Exclude<ReasoningEffort, 'ultra'>;

export interface TurnModelOptions {
  reasoningEffort?: ReasoningEffort;
  fast?: boolean;
}

export interface ModelSelection {
  tenantId: string;
  provider: ProviderKind;
  accountId?: string;
  modelId: string;
}

export interface ChatStreamInput extends ModelSelection, TurnModelOptions {
  messages: ChatMessage[];
  tools?: LlmToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  abortSignal?: AbortSignal;
}

export interface NativeToolDiscovery {
  stream(input: ChatStreamInput, deferredTools: readonly LlmToolSpec[]): AsyncIterable<LlmEvent>;
}

export interface ProviderModelGateway {
  knownModelLimits?(provider: ProviderKind, modelId: string): RuntimeModelLimits | undefined;
  nativeToolDiscovery?(selection: ModelSelection): Promise<NativeToolDiscovery | undefined>;
  listModels(tenantId: string, provider: ProviderKind, accountId?: string): Promise<ModelSummary[]>;
  complete(input: {
    tenantId: string;
    provider: ProviderKind;
    accountId?: string;
    modelId: string;
    messages: ChatMessage[];
    tools?: LlmToolSpec[];
    maxOutputTokens?: number;
    temperature?: number;
  }): Promise<ChatCompletion>;
  stream(input: ChatStreamInput): AsyncIterable<LlmEvent>;
}

export class ProviderAccountSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderAccountSelectionError';
  }
}
