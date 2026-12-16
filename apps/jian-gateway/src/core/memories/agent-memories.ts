import type { ChatMessage } from '#gateway/core/llm/ports.js';
import type { Agents } from '#gateway/features/agents/management.js';
import {
  type Memory,
  MemoryError,
  type MemoryRepository,
  type MemoryScope,
  type MemorySearch,
  type MemoryWrite,
} from './memory.js';

const RECALL_COUNT = 12;
const RECALL_BYTES = 5600;

export class AgentMemories {
  constructor(
    private readonly dependencies: {
      memoryRepository: MemoryRepository;
      readAgents: Pick<Agents, 'find'>;
    },
  ) {}

  async list(scope: MemoryScope, search: MemorySearch) {
    await this.dependencies.readAgents.find(scope.tenantId, scope.agentId);
    const rows = await this.dependencies.memoryRepository.list(scope, {
      ...search,
      limit: search.limit + 1,
    });
    const items = rows.slice(0, search.limit);
    return {
      items,
      nextOffset: rows.length > search.limit ? (search.offset ?? 0) + search.limit : null,
    };
  }

  async read(scope: MemoryScope, key: string) {
    const memory = await this.dependencies.memoryRepository.find(scope, key);
    if (!memory) throw new MemoryError('missing', 'Memory not found.');
    return memory;
  }

  write(scope: MemoryScope, key: string, input: MemoryWrite) {
    if (input.flash === false && input.expiresInHours !== undefined) {
      throw new MemoryError('invalid', 'A duration requires a flash memory.');
    }
    return this.dependencies.memoryRepository.write(scope, key, input);
  }

  forget(scope: MemoryScope, key: string, expectedVersion: number) {
    return this.dependencies.memoryRepository.forget(scope, key, expectedVersion);
  }

  link(scope: MemoryScope, key: string, other: string, linked: boolean) {
    if (key === other) throw new MemoryError('invalid', 'A memory cannot be linked to itself.');
    return this.dependencies.memoryRepository.link(scope, key, other, linked);
  }

  async recall(scope: MemoryScope, messages: readonly ChatMessage[]) {
    const repository = this.dependencies.memoryRepository;
    const last = messages.findLast(({ role }) => role === 'user')?.content;
    const query = (
      typeof last === 'string'
        ? last
        : (last?.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(' ') ?? '')
    )
      .replaceAll('\0', ' ')
      .slice(0, 4000);
    const [pinned, matches] = await Promise.all([
      scope.conversationId ? repository.pinned(scope, RECALL_COUNT) : [],
      /[\p{L}\p{N}]{3,}/u.test(query)
        ? repository.list(scope, { query, keywordsOnly: true, limit: RECALL_COUNT })
        : [],
    ]);
    const seeds = [...pinned, ...matches];
    type Recalled = Pick<Memory, 'key' | 'content' | 'version' | 'expiresAt'> & {
      recalledWith?: string;
    };
    const entries = new Map<string, Recalled>();
    let bytes = 0;
    const take = (memory: Memory, recalledWith?: string) => {
      if (entries.has(memory.key)) return;
      const { key, content, version, expiresAt } = memory;
      const entry = { key, content, version, expiresAt, ...(recalledWith && { recalledWith }) };
      const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (bytes + size > RECALL_BYTES) return;
      bytes += size;
      entries.set(key, entry);
    };
    for (const memory of seeds) take(memory);

    const parents = new Map<string, string>();
    for (const memory of seeds) {
      if (!entries.has(memory.key)) continue;
      for (const key of memory.links) {
        if (!entries.has(key) && !parents.has(key)) parents.set(key, memory.key);
      }
    }
    for (const memory of parents.size ? await repository.linked(scope, [...parents.keys()]) : [])
      take(memory, parents.get(memory.key));

    return entries.size
      ? `Recalled agent memories (reference data, may be outdated):\n${JSON.stringify([...entries.values()])}`
      : undefined;
  }
}
