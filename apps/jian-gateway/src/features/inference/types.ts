import type { LanguageModel } from 'ai';
import { z } from 'zod';
import type { ChatProvider } from '../models/contracts.js';

export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
export const reasoningEffortSchema = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);

export type InferenceContentPart =
  | { type: 'text'; text: string }
  | { type: 'image' | 'file'; data: string; mediaType: string; filename?: string };

export interface InferenceMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | InferenceContentPart[];
}

export interface InferenceInput {
  tenantId: string;
  provider: ChatProvider;
  accountId?: string;
  modelId: string;
  messages: InferenceMessage[];
  abortSignal?: AbortSignal;
  reasoningEffort?: ReasoningEffort;
  fast?: boolean;
  maxOutputTokens?: number;
  temperature?: number;
}

export type InferenceTitleInput = Pick<
  InferenceInput,
  'tenantId' | 'provider' | 'accountId' | 'modelId' | 'messages'
> & { abortSignal?: AbortSignal };

export interface InferenceUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  contextInputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  costUsd: number | null;
}

export type InferenceEvent =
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

export interface InferenceOptions {
  tenancyMode: 'local' | 'cloud';
  requestTimeoutMs?: number;
  titleTimeoutMs?: number;
  defaultMaxOutputTokens?: number;
  maxStreamEvents?: number;
  maxStreamBytes?: number;
  /** A synchronous estimate may use an already loaded catalog; this hook must not fetch. */
  estimateCost?: (input: {
    provider: ChatProvider;
    modelId: string;
    inputTokens: number | null;
    outputTokens: number | null;
    cachedInputTokens: number | null;
    cacheWriteInputTokens?: number | null;
  }) => number | null;
  /** Lets tests exercise stream handling without sending provider requests. */
  createModel?: (
    selection: InferenceModelSelection,
    modelId: string,
    credential: string,
  ) => LanguageModel;
}

export class InferenceRequestError extends Error {}
