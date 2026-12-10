import type { ChatMessage, ChatUsage } from './ports.js';

export interface LlmConversationSummary {
  id: string;
  title: string | null;
  createdAt: string;
}

export interface LlmConversationMessage {
  id: string;
  role: ChatMessage['role'];
  content: ChatMessage['content'];
  createdAt: string;
}

export interface StartedLlmTurn {
  conversationId: string;
  runId: string;
  messages: ChatMessage[];
}

export interface LlmUsageSummary {
  provider: string;
  modelId: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  estimatedCostUsd: number | null;
  unpricedCalls: number;
}

export interface LlmConversationRepository {
  startTurn(input: {
    tenantId: string;
    agentId: string;
    conversationId?: string;
    messages: ChatMessage[];
    provider: string;
    accountId?: string;
    modelId: string;
  }): Promise<StartedLlmTurn | null>;
  completeTurn(input: {
    tenantId: string;
    agentId: string;
    conversationId: string;
    runId: string;
    assistantMessage: ChatMessage;
    output: string;
    usage: ChatUsage;
  }): Promise<void>;
  failTurn(
    tenantId: string,
    runId: string,
    message: string,
    status?: 'failed' | 'interrupted',
  ): Promise<void>;
  list(tenantId: string, agentId: string): Promise<LlmConversationSummary[]>;
  read(
    tenantId: string,
    agentId: string,
    conversationId: string,
  ): Promise<LlmConversationMessage[] | null>;
  usage(input: { tenantId: string; agentId?: string; days: number }): Promise<LlmUsageSummary[]>;
  delete(tenantId: string, agentId: string, conversationId: string): Promise<boolean>;
}

export class LlmConversationNotFoundError extends Error {
  constructor() {
    super('Conversation not found.');
    this.name = 'LlmConversationNotFoundError';
  }
}
