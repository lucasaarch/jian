import { z } from 'zod';
import { turnReasoningEffort } from '#gateway/schema.js';
import type { ChatProvider } from '../models/contracts.js';

export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
export const reasoningEffortSchema = z.enum(turnReasoningEffort.enumValues);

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
  /** Durable callers set zero and schedule retries from their saved checkpoint. */
  maxRetries?: number;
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

export class InferenceRequestError extends Error {}
