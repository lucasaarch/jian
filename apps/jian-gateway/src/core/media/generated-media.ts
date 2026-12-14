import type { ChatProject } from '../llm/chat-project.js';

export interface MediaTurnScope {
  tenantId: string;
  agentId: string;
  conversationId: string;
  runId: string;
  project?: ChatProject;
}

export interface GeneratedMedia<Mime extends string> {
  bytes: Uint8Array;
  mimeType: Mime;
}

export interface GeneratedMediaStore<Mime extends string> {
  save(scope: MediaTurnScope, media: GeneratedMedia<Mime>): Promise<string>;
  read(tenantId: string, id: string): Promise<GeneratedMedia<Mime> | undefined>;
}
