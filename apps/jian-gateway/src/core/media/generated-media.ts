import type { ChatSources } from '../llm/chat-sources.js';
import type { ChatMessage } from '../llm/ports.js';

export interface MediaTurnScope {
  tenantId: string;
  agentId: string;
  conversationId: string;
  runId: string;
  attemptId?: string;
  initialCommand?: ChatMessage;
  workerId?: string;
  source?: import('../communications/runner.js').CommunicationSource;
  sources?: ChatSources;
}

export interface GeneratedMedia<Mime extends string> {
  bytes: Uint8Array;
  mimeType: Mime;
}

export interface GeneratedMediaStore<Mime extends string> {
  save(scope: MediaTurnScope, media: GeneratedMedia<Mime>): Promise<string>;
  read(tenantId: string, id: string): Promise<GeneratedMedia<Mime> | undefined>;
}
