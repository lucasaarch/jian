import { readFile } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { contacts } from '../src/storage/schema.js';
import { testServices } from './helpers/services.js';

const model = { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' } as const;

it('makes every conversation that existed before it ask first', async () => {
  const services = await testServices();
  const db = services.store.db;
  const profile = await services.profiles.createProfile({
    name: 'Atlas',
    instructions: 'Help.',
    model,
  });
  const session = await services.sessions.createSession(profile.id, {
    title: 'Old',
    channel: 'api',
  });

  // The tables as they were: no protection, no approval, nobody allowed to approve.
  await db.execute(sql`ALTER TABLE sessions DROP COLUMN protection`);
  await db.execute(sql`ALTER TABLE runs DROP COLUMN approval`);
  await db.execute(sql`ALTER TABLE runs DROP COLUMN action`);
  await db.execute(sql`ALTER TABLE contacts DROP COLUMN is_owner`);
  const migration = await readFile(
    new URL('../migrations/0075_protection-and-approvals.sql', import.meta.url),
    'utf8',
  );
  for (const statement of migration.split('--> statement-breakpoint')) {
    await db.execute(sql.raw(statement));
  }

  // Earlier releases allowed both rooms and individuals to approve. Neither identifies the owner.
  const channelId = crypto.randomUUID();
  await db.execute(sql`INSERT INTO channels (id, profile_id, type, webhook_token_hash)
    VALUES (${channelId}, ${profile.id}, 'telegram', ${crypto.randomUUID()})`);
  for (const scope of ['group', 'direct']) {
    await db.execute(sql`INSERT INTO contacts (id,profile_id,channel_id,scope,chat_id,actor_id,status,can_approve)
      VALUES (${crypto.randomUUID()},${profile.id},${channelId},${scope},${scope},${scope},'approved',true)`);
  }
  const identity = await readFile(
    new URL('../migrations/0125_contact-owner.sql', import.meta.url),
    'utf8',
  );
  for (const statement of identity.split('--> statement-breakpoint'))
    await db.execute(sql.raw(statement));
  await db.execute(
    sql.raw(
      await readFile(
        new URL('../migrations/0126_remove-channel-templates.sql', import.meta.url),
        'utf8',
      ),
    ),
  );
  const migrated = await db
    .select({ isOwner: contacts.isOwner, status: contacts.status })
    .from(contacts)
    .where(eq(contacts.profileId, profile.id));
  expect(migrated).toEqual(Array(2).fill({ isOwner: false, status: 'approved' }));
  expect((await services.sessions.session(profile.id, session.id)).protection).toBe('ask');
  await expect(
    db.execute(sql`UPDATE sessions SET protection = 'none' WHERE id = ${session.id}`),
  ).rejects.toThrow();
});

it('still reads the usage and settings Jev kept while it checked actions', async () => {
  const services = await testServices();
  const db = services.store.db;
  const day = new Date().toISOString().slice(0, 10);

  await db.execute(sql`INSERT INTO decision_usage (day, use, requests, cached, input_tokens, output_tokens)
    VALUES (${day}, 'actions', 4, 0, 40, 4), (${day}, 'replies', 2, 0, 20, 2)`);
  await db.execute(sql`INSERT INTO gateway_settings (key, value)
    VALUES ('decisions', ${JSON.stringify({ uses: { actions: false, replies: false } })}::jsonb)`);

  const status = await services.decisions.status();

  expect(status.usage.map((item) => item.use)).toEqual(['replies']);
  expect(status.uses).not.toHaveProperty('actions');
  expect(status.uses.replies).toBe(false);
});
