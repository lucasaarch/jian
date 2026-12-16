import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '#gateway/database.js';
import {
  createAgent as createAgentProfile,
  removeAgent,
} from '#gateway/features/agents/management.js';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import {
  ConversationBusyError,
  ConversationNotFoundError,
  deleteConversation,
  listConversations,
  readConversation,
  readConversationUsage,
  updateConversation,
} from '#gateway/features/conversations/history.js';
import { conversationMessages, conversationRuns, conversations } from '#gateway/schema.js';

const externalDatabaseUrl = process.env.TEST_DATABASE_URL;
const disposableName = `jian_conversations_${randomBytes(6).toString('hex')}`;
let database: Database | undefined;
let adminUrl: URL | undefined;
let adminDatabase = 'postgres';

describe.skipIf(!externalDatabaseUrl)('conversation PostgreSQL integration', () => {
  beforeAll(async () => {
    if (!externalDatabaseUrl) return;

    adminUrl = new URL(externalDatabaseUrl);
    adminDatabase = adminUrl.pathname.slice(1) || 'postgres';
    const admin = new Client({ connectionString: externalDatabaseUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${disposableName}"`);
    } finally {
      await admin.end();
    }

    const testUrl = new URL(externalDatabaseUrl);
    testUrl.pathname = `/${disposableName}`;
    database = createDatabase({
      DATABASE_URL: testUrl.toString(),
      DATABASE_DIR: join(tmpdir(), disposableName),
      DATABASE_PORT: 0,
    });
    await database.migrate();
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    if (!externalDatabaseUrl || !adminUrl) return;

    adminUrl.pathname = `/${adminDatabase}`;
    const admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${disposableName}"`);
    } finally {
      await admin.end();
    }
  });

  it('returns saved history in bounded, exclusive cursor pages and enforces tenant scope', async () => {
    const owner = await createAgent('historyowner');
    const other = await createAgent('historyother');
    const conversationId = randomUUID();
    const db = requireDatabase().db;
    await db.insert(conversations).values({
      id: conversationId,
      tenantId: owner.tenantId,
      agentId: owner.agentId,
      title: 'Paged history',
    });

    const ids = Array.from({ length: 105 }, () => randomUUID());
    await db.insert(conversationMessages).values(
      ids.map((id, index) => ({
        id,
        tenantId: owner.tenantId,
        conversationId,
        sequence: index + 1,
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        text: `Message ${index + 1}`,
        parts: null,
      })),
    );

    const latestPage = await readConversation(db, owner.tenantId, owner.agentId, conversationId);
    expect(latestPage?.map(({ id }) => id)).toEqual(ids.slice(5));
    const olderPage = await readConversation(
      db,
      owner.tenantId,
      owner.agentId,
      conversationId,
      ids[5],
    );
    expect(olderPage?.map(({ id }) => id)).toEqual(ids.slice(0, 5));
    expect(olderPage?.[0]).toMatchObject({ role: 'user', content: 'Message 1' });

    await expect(
      readConversation(db, other.tenantId, other.agentId, conversationId),
    ).resolves.toBeNull();
  });

  it('renames, archives, restores, and blocks archive/delete while a turn is running', async () => {
    const { db } = requireDatabase();
    const owner = await createAgent('archiveowner');
    const other = await createAgent('archiveother');
    const conversationId = await createConversation(owner, 'First title');

    await updateConversation(db, {
      tenantId: owner.tenantId,
      agentId: owner.agentId,
      conversationId,
      changes: { title: 'Renamed conversation' },
    });
    expect(await listConversations(db, owner.tenantId, owner.agentId)).toMatchObject([
      { id: conversationId, title: 'Renamed conversation', archived: false },
    ]);

    await updateConversation(db, {
      tenantId: owner.tenantId,
      agentId: owner.agentId,
      conversationId,
      changes: { archived: true },
    });
    expect(await listConversations(db, owner.tenantId, owner.agentId)).toEqual([]);
    expect(await listConversations(db, owner.tenantId, owner.agentId, true)).toMatchObject([
      { id: conversationId, archived: true },
    ]);

    await updateConversation(db, {
      tenantId: owner.tenantId,
      agentId: owner.agentId,
      conversationId,
      changes: { archived: false },
    });
    expect(await listConversations(db, owner.tenantId, owner.agentId)).toMatchObject([
      { id: conversationId, archived: false },
    ]);

    const staleConversationId = await createConversation(owner, 'Expired run');
    await insertRun(owner, staleConversationId, {
      status: 'running',
      leaseUntil: new Date(Date.now() - 1_000),
    });
    expect(await listConversations(db, owner.tenantId, owner.agentId)).toContainEqual(
      expect.objectContaining({ id: staleConversationId, status: 'idle' }),
    );

    await insertRun(owner, conversationId, { status: 'running' });
    expect(await listConversations(db, owner.tenantId, owner.agentId)).toContainEqual(
      expect.objectContaining({ id: conversationId, status: 'running' }),
    );
    await expect(
      updateConversation(db, {
        tenantId: owner.tenantId,
        agentId: owner.agentId,
        conversationId,
        changes: { archived: true },
      }),
    ).rejects.toBeInstanceOf(ConversationBusyError);
    await expect(
      deleteConversation(db, { tenantId: owner.tenantId, agentId: owner.agentId, conversationId }),
    ).rejects.toBeInstanceOf(ConversationBusyError);

    await expect(
      updateConversation(db, {
        tenantId: other.tenantId,
        agentId: other.agentId,
        conversationId,
        changes: { title: 'Out of scope' },
      }),
    ).rejects.toBeInstanceOf(ConversationNotFoundError);
  });

  it('serializes conversation deletion with an independent agent deletion', async () => {
    const owner = await createAgent('cascadeowner');
    const conversationId = await createConversation(owner, 'Cascade race');
    const db = requireDatabase().db;
    const [conversationRemoval, agentRemoval] = await Promise.allSettled([
      deleteConversation(db, { tenantId: owner.tenantId, agentId: owner.agentId, conversationId }),
      removeAgent(db, { tenantId: owner.tenantId, id: owner.agentId }),
    ]);

    expect(agentRemoval.status).toBe('fulfilled');
    if (conversationRemoval.status === 'rejected') {
      const error = conversationRemoval.reason;
      expect(
        error instanceof AgentNotFoundError || error instanceof ConversationNotFoundError,
      ).toBe(true);
    }
    await expect(
      db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, owner.tenantId),
            eq(conversations.agentId, owner.agentId),
            eq(conversations.id, conversationId),
          ),
        ),
    ).resolves.toEqual([]);
  });

  it('aggregates only completed runs for the requested tenant, agent, and date range', async () => {
    const { db } = requireDatabase();
    const owner = await createAgent('usageowner');
    const other = await createAgent('usageother');
    const firstConversation = await createConversation(owner, 'Usage one');
    const secondConversation = await createConversation(owner, 'Usage two');
    const otherConversation = await createConversation(other, 'Other tenant');

    await insertRun(owner, firstConversation, {
      status: 'completed',
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 2,
      costUsd: 0.002,
    });
    await insertRun(owner, secondConversation, {
      status: 'completed',
      inputTokens: 4,
      outputTokens: null,
      cachedInputTokens: null,
      costUsd: null,
    });
    await insertRun(owner, secondConversation, {
      status: 'failed',
      inputTokens: 900,
      outputTokens: 900,
      cachedInputTokens: 0,
      costUsd: 5,
    });
    await insertRun(owner, secondConversation, {
      status: 'completed',
      inputTokens: 1_000,
      outputTokens: 1_000,
      cachedInputTokens: 0,
      costUsd: 3,
      createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000),
    });
    await insertRun(other, otherConversation, {
      status: 'completed',
      inputTokens: 800,
      outputTokens: 800,
      cachedInputTokens: 0,
      costUsd: 1,
    });

    await expect(readConversationUsage(db, owner.tenantId, 30, owner.agentId)).resolves.toEqual([
      {
        provider: 'openai',
        modelId: 'fixture-model',
        calls: 2,
        inputTokens: 14,
        outputTokens: 5,
        cachedInputTokens: 2,
        estimatedCostUsd: 0.002,
        unpricedCalls: 1,
      },
    ]);
    await expect(readConversationUsage(db, other.tenantId, 30)).resolves.toMatchObject([
      { calls: 1, inputTokens: 800, estimatedCostUsd: 1 },
    ]);
  });
});

function requireDatabase() {
  if (!database) throw new Error('The disposable conversation database is unavailable.');
  return database;
}

async function createAgent(prefix: string) {
  const tenantId = `${prefix}${randomBytes(4).toString('hex')}`;
  const agent = await createAgentProfile(requireDatabase().db, {
    tenantId,
    name: 'Test agent',
    instructions: '',
    avatar: null,
  });
  return { tenantId, agentId: agent.id };
}

async function createConversation(owner: { tenantId: string; agentId: string }, title: string) {
  const id = randomUUID();
  await requireDatabase().db.insert(conversations).values({
    id,
    tenantId: owner.tenantId,
    agentId: owner.agentId,
    title,
  });
  return id;
}

async function insertRun(
  owner: { tenantId: string; agentId: string },
  conversationId: string,
  overrides: Partial<typeof conversationRuns.$inferInsert>,
) {
  const now = new Date();
  await requireDatabase()
    .db.insert(conversationRuns)
    .values({
      id: randomUUID(),
      tenantId: owner.tenantId,
      agentId: owner.agentId,
      conversationId,
      requestId: randomUUID(),
      requestFingerprint: randomUUID(),
      status: 'completed',
      provider: 'openai',
      accountId: randomUUID(),
      modelId: 'fixture-model',
      ownerId: randomUUID(),
      leaseUntil: new Date(now.getTime() + 60_000),
      startedAt: now,
      finishedAt: now,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedInputTokens: 0,
      contextInputTokens: null,
      costUsd: null,
      ...overrides,
    });
}
