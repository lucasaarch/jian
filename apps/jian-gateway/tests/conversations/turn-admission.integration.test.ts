import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { eq } from 'drizzle-orm';

const tenantId = 'local';
const agentId = '6dd7905a-3c18-46da-b56b-3a77602fed37';
const providerId = 'ae409d43-0e3a-47fd-b92e-146a836f70ba';
let databaseDirectory = '';
let processDatabase: typeof import('../../src/database/default.js').processDatabase;
let database: typeof import('../../src/database/default.js').db;
let admitTurn: typeof import('../../src/features/conversations/turn-state.js').admitTurn;
let claimTurn: typeof import('../../src/features/conversations/turn-state.js').claimTurn;
let readTurnAgent: typeof import('../../src/features/conversations/turn-state.js').readTurnAgent;
let saveTurnText: typeof import('../../src/features/conversations/turn-state.js').saveTurnText;
let schema: typeof import('../../src/schema.js');

before(async () => {
  databaseDirectory = await mkdtemp(join(tmpdir(), 'jian-gateway-test-'));
  process.env.TENANCY_MODE = 'local';
  process.env.DATABASE_DIR = databaseDirectory;
  process.env.DATABASE_PORT = String(await availablePort());
  process.env.JIAN_MASTER_KEY = Buffer.alloc(32).toString('base64');
  delete process.env.DATABASE_URL;
  delete process.env.JIAN_REDIS_URL;

  ({ processDatabase } = await import('../../src/database/default.js'));
  ({ db: database } = await import('../../src/database/default.js'));
  ({ admitTurn, claimTurn, readTurnAgent, saveTurnText } = await import(
    '../../src/features/conversations/turn-state.js'
  ));
  schema = await import('../../src/schema.js');
  await processDatabase.migrate();

  await database.insert(schema.tenants).values([{ id: tenantId }, { id: 'othertenant' }]);
  await database.insert(schema.agents).values({
    id: agentId,
    tenantId,
    name: 'Test agent',
  });
  await database.insert(schema.providers).values({
    id: providerId,
    tenantId,
    kind: 'openai',
    mode: 'api',
    label: 'Test provider',
    credential: Buffer.from('test-credential-envelope'),
  });
});

after(async () => {
  await processDatabase?.close();
  if (databaseDirectory) await rm(databaseDirectory, { recursive: true, force: true });
});

test('turn admission is idempotent, tenant-scoped and fenced after lease recovery', async () => {
  const requestId = randomUUID();
  const input = {
    tenantId,
    agentId,
    requestId,
    provider: 'openai' as const,
    modelId: 'test-model',
    protection: 'auto' as const,
    messages: [{ role: 'user' as const, content: 'Remember this request.' }],
  };

  const ownerId = 'eaf97b11-3f64-427f-b882-83c0cd41ec31';
  const [first, replay] = await Promise.all([
    admitTurn(ownerId, input, input.messages),
    admitTurn(ownerId, input, input.messages),
  ]);

  assert.equal(first.run.id, replay.run.id);
  assert.equal([first.work, replay.work].filter(Boolean).length, 1);
  assert.equal([first.work, replay.work].filter((work) => work === null).length, 1);

  const runs = await database
    .select()
    .from(schema.conversationRuns)
    .where(eq(schema.conversationRuns.requestId, requestId));
  const messages = await database
    .select()
    .from(schema.conversationMessages)
    .where(eq(schema.conversationMessages.conversationId, first.run.conversationId));

  assert.equal(runs.length, 1);
  assert.equal(messages.filter(({ role }) => role === 'user').length, 1);
  assert.equal(messages.filter(({ role }) => role === 'assistant').length, 1);

  const draft = messages.find(({ role, inProgress }) => role === 'assistant' && inProgress);
  assert.ok(draft);
  const previousTurn = {
    tenantId,
    agentId,
    conversationId: first.run.conversationId,
    runId: first.run.id,
    ownerId,
  };
  const recoveryOwner = '2f2d8fc9-0a67-4daa-ae50-b64ee7ae6d15';

  await database
    .update(schema.conversationRuns)
    .set({ leaseUntil: new Date(Date.now() - 60_000) })
    .where(eq(schema.conversationRuns.id, first.run.id));
  assert.equal((await claimTurn(first.run.id, recoveryOwner))?.run.ownerId, recoveryOwner);
  assert.equal(await saveTurnText(previousTurn, draft.id, 'stale output'), false);
  assert.equal(
    await saveTurnText({ ...previousTurn, ownerId: recoveryOwner }, draft.id, 'current output'),
    true,
  );

  await assert.rejects(
    readTurnAgent({ tenantId: 'othertenant', agentId }),
    (error: unknown) => error instanceof Error && error.message === 'Agent not found.',
  );
});

async function availablePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a test port.');
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}
