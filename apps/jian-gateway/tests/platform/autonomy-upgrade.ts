import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { resolveMigrationsFolder } from '../../src/platform/database/migration-folder.js';
import type { PostgresDatabase } from '../../src/platform/database/postgres-database.js';

export async function expectAutonomyUpgrade(database: PostgresDatabase) {
  const upgrade = await readFile(
    join(resolveMigrationsFolder(import.meta.url), '0134_autonomy-control.sql'),
    'utf8',
  );
  const rollback = new Error('Roll back the upgrade fixture');
  await expect(
    database.db.transaction(async (tx) => {
      // Recreate the pre-upgrade constraint with the real, deferred gateway change triggers.
      await tx.execute(
        sql.raw(`
      ALTER TABLE runs DROP COLUMN autonomy;
      ALTER TABLE sessions DROP CONSTRAINT sessions_protection;
      ALTER TABLE sessions ADD CONSTRAINT sessions_protection CHECK(protection IN ('ask','auto','full'));
      INSERT INTO sessions(id,tenant_id,profile_id,channel,title,protection,objective)
      SELECT gen_random_uuid(),tenant_id,id,'llm','Existing conversation','ask','{"text":"Prepare agenda","status":"open"}'
      FROM agents WHERE tenant_id='local' LIMIT 1;
      SET CONSTRAINTS sessions_gateway_change IMMEDIATE;
      SET CONSTRAINTS sessions_gateway_change DEFERRED;
    `),
      );
      for (const statement of upgrade.split('--> statement-breakpoint'))
        await tx.execute(sql.raw(statement));
      const result = await tx.execute(
        sql`SELECT protection,objective FROM sessions WHERE title='Existing conversation'`,
      );
      expect(result.rows).toMatchObject([
        { protection: 'auto', objective: { text: 'Prepare agenda', status: 'active' } },
      ]);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}
