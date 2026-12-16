import type {
  CommunicationSource,
  OriginalAudio,
  SenderIdentity,
} from '#gateway/core/communications/runner.js';
import type { RuntimeProgress } from '#gateway/core/runtime/run-progress.js';
import type { ChatSources } from './chat-sources.js';
import type { ChatMessage, ChatUsage, ModelSelection, TurnModelOptions } from './ports.js';

export const NEW_THREAD_TITLE = 'New thread';
export const MAX_CONVERSATION_TITLE_LENGTH = 120;

export interface ConversationScope {
  tenantId: string;
  agentId: string;
  conversationId: string;
}

export interface ConversationTitleSource {
  model?: Omit<ModelSelection, 'tenantId'>;
  firstMessage?: ChatMessage['content'];
}

export interface LlmConversationSummary {
  id: string;
  title: string | null;
  createdAt: string;
  lastCompletedAt?: string;
  channel?: SenderIdentity['channel'];
  archived: boolean;
  sources?: ChatSources;
  status: 'idle' | 'running' | 'done' | 'pending';
}

export interface LlmConversationChanges {
  title?: string;
  archived?: boolean;
}

export type LiveCallRecap = { durationMs: number; summary?: string | null };

export interface LlmConversationMessage {
  id: string;
  role: ChatMessage['role'];
  content: ChatMessage['content'];
  createdAt: string;
  liveCall?: LiveCallRecap;
  receivedAudio?: { id: string; mediaType: string };
  liveDelegated?: boolean;
  inProgress?: boolean;
}

export interface ContextCheckpoint {
  throughMessageId: string;
  text: string;
}

export interface CheckpointSource {
  historyComplete: boolean;
  historyRunEnds: readonly string[];
  previous?: ContextCheckpoint;
}

export interface StartedLlmTurn {
  conversationId: string;
  newConversation?: boolean;
  sources?: ChatSources;
  runId: string;
  attemptId: string;
  previousProgress?: RuntimeProgress;
  messages: ChatMessage[];
  historyRunLengths: number[];
  checkpointSource?: CheckpointSource;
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

export interface ConversationTitleRepository {
  readTitleSource(scope: ConversationScope): Promise<ConversationTitleSource | null>;
  setInitialTitle(scope: ConversationScope, title: string): Promise<void>;
}

export interface LlmConversationRepository {
  startTurn(
    input: TurnModelOptions & {
      tenantId: string;
      agentId: string;
      conversationId?: string;
      sources?: ChatSources;
      source?: CommunicationSource;
      sender?: SenderIdentity;
      originalAudio?: OriginalAudio;
      protection?: 'auto' | 'full';
      messages: ChatMessage[];
      provider: string;
      accountId?: string;
      modelId: string;
      historyBudget: { bytes: number; messages: number };
      purpose?: 'live-delegation';
      request?: { id: string; fingerprintInput: string };
    },
  ): Promise<StartedLlmTurn | null>;
  saveProgress(input: {
    tenantId: string;
    runId: string;
    attemptId: string;
    progress: RuntimeProgress;
  }): Promise<void>;
  completeTurn(input: {
    tenantId: string;
    agentId: string;
    conversationId: string;
    runId: string;
    attemptId: string;
    generatedMessages: ChatMessage[];
    checkpoint?: ContextCheckpoint & { previousThroughMessageId?: string };
    output: string;
    usage: ChatUsage;
    purpose?: 'live-delegation';
  }): Promise<void>;
  failTurn(
    tenantId: string,
    runId: string,
    attemptId: string,
    message: string,
    status?: 'failed' | 'interrupted',
    partialUsage?: ChatUsage,
  ): Promise<void>;
  list(
    tenantId: string,
    agentId: string,
    includeArchived?: boolean,
  ): Promise<LlmConversationSummary[]>;
  update(
    tenantId: string,
    agentId: string,
    conversationId: string,
    changes: LlmConversationChanges,
  ): Promise<boolean>;
  read(
    tenantId: string,
    agentId: string,
    conversationId: string,
    before?: string,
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

export class LlmConversationBusyError extends Error {
  constructor() {
    super('This conversation already has a running turn.');
    this.name = 'LlmConversationBusyError';
  }
}

export class LlmConversationArchivedError extends Error {
  constructor() {
    super('Restore this conversation before sending a message.');
    this.name = 'LlmConversationArchivedError';
  }
}

export class LlmRunResumeConflictError extends Error {
  constructor(message = 'The turn cannot be resumed with this request.') {
    super(message);
    this.name = 'LlmRunResumeConflictError';
  }
}
