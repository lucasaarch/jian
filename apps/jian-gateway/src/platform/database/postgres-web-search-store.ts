import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type WebSearchConnection,
  type WebSearchProvider,
  type WebSearchStore,
  webSearchProviders,
} from '#gateway/core/web-search/web-search.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { gatewaySecrets } from '#gateway/platform/database/schema.js';
import type { CipherEnvelope, MasterKeyring } from '#gateway/platform/security/master-keyring.js';

// Secret names are unique across the database, even when their owner is a tenant.
const secretName = (tenantId: string) => `web-search:${tenantId}`;
const connection = z.object({ provider: z.enum(webSearchProviders), apiKey: z.string() });
const payload = z.union([z.array(connection), connection]);
const scope = (tenantId: string) =>
  and(eq(gatewaySecrets.tenantId, tenantId), eq(gatewaySecrets.name, secretName(tenantId)));

export class PostgresWebSearchStore implements WebSearchStore {
  private readonly db: LegacyJianDatabase;
  private readonly keys: MasterKeyring;

  constructor({
    database,
    masterKeyring,
  }: {
    database: { db: LegacyJianDatabase };
    masterKeyring: MasterKeyring;
  }) {
    this.db = database.db;
    this.keys = masterKeyring;
  }

  async read(
    tenantId: string,
    db: Pick<LegacyJianDatabase, 'select'> = this.db,
  ): Promise<WebSearchConnection[]> {
    const [saved] = await db
      .select({ envelope: gatewaySecrets.envelope })
      .from(gatewaySecrets)
      .where(scope(tenantId));
    if (!saved) return [];
    const clear = this.keys.decryptCredential(
      tenantId,
      secretName(tenantId),
      saved.envelope as CipherEnvelope,
    );
    try {
      const connections = payload.safeParse(JSON.parse(clear.toString('utf8')));
      if (!connections.success) throw new Error('Malformed web search configuration.');
      return Array.isArray(connections.data) ? connections.data : [connections.data];
    } finally {
      clear.fill(0);
    }
  }

  save(tenantId: string, item: WebSearchConnection): Promise<WebSearchConnection[]> {
    return this.update(tenantId, (current) => [
      ...current.filter(({ provider }) => provider !== item.provider),
      item,
    ]);
  }

  remove(tenantId: string, kind: WebSearchProvider): Promise<WebSearchConnection[]> {
    return this.update(tenantId, (current) => current.filter(({ provider }) => provider !== kind));
  }

  private update(
    tenantId: string,
    change: (current: WebSearchConnection[]) => WebSearchConnection[],
  ): Promise<WebSearchConnection[]> {
    const name = secretName(tenantId);
    return this.db.transaction(async (tx) => {
      // Serialize edits to individual providers within this tenant's encrypted record.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`);
      const next = change(await this.read(tenantId, tx));
      if (!next.length) {
        await tx.delete(gatewaySecrets).where(scope(tenantId));
        return next;
      }

      const envelope = this.keys.encryptCredential(tenantId, name, JSON.stringify(next));
      const [saved] = await tx
        .insert(gatewaySecrets)
        .values({ tenantId, name, envelope })
        .onConflictDoUpdate({
          target: gatewaySecrets.name,
          set: { envelope, updatedAt: new Date() },
          setWhere: eq(gatewaySecrets.tenantId, tenantId),
        })
        .returning({ name: gatewaySecrets.name });
      if (!saved) throw new Error('The web search credential belongs to another tenant.');
      return next;
    });
  }
}
