export const MEMORY_CONTENT_LIMIT = 4000;
export const FLASH_HOURS = { min: 1, max: 24, default: 24 } as const;
export const MEMORY_LINK_LIMIT = 12;
export const MEMORY_KEY_PATTERN = /^[a-z0-9_-]{1,100}$/;

export interface MemoryScope {
  tenantId: string;
  agentId: string;
  conversationId?: string;
}

export interface Memory {
  key: string;
  content: string;
  version: number;
  sourceConversationId: string | null;
  updatedAt: string;
  expiresAt: string | null;
  links: string[];
}

export interface MemorySearch {
  query?: string;
  keywordsOnly?: boolean;
  kind?: 'permanent' | 'flash';
  limit: number;
  offset?: number;
}

export interface MemoryWrite {
  content: string;
  expectedVersion: number;
  flash?: boolean;
  expiresInHours?: number;
}

export class MemoryError extends Error {
  constructor(
    readonly kind: 'invalid' | 'missing' | 'conflict',
    message: string,
  ) {
    super(message);
  }
}

export interface MemoryRepository {
  list(scope: MemoryScope, search: MemorySearch): Promise<Memory[]>;
  find(scope: MemoryScope, key: string): Promise<Memory | undefined>;
  pinned(scope: MemoryScope, limit: number): Promise<Memory[]>;
  linked(scope: MemoryScope, keys: string[]): Promise<Memory[]>;
  write(scope: MemoryScope, key: string, input: MemoryWrite): Promise<Memory>;
  forget(scope: MemoryScope, key: string, expectedVersion: number): Promise<void>;
  link(scope: MemoryScope, key: string, other: string, linked: boolean): Promise<Memory>;
}
