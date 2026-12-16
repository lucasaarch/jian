import { and, eq, sql } from 'drizzle-orm';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { gatewaySecrets } from '#gateway/platform/database/schema.js';
import {
  type CloudGatewayLink,
  type CloudLinkStore,
  cloudGatewayLink,
} from '#gateway/platform/plugins/jian-cloud.js';
import type { CipherEnvelope, MasterKeyring } from '#gateway/platform/security/master-keyring.js';

const nameFor = (tenantId: string) => `jian-cloud:${tenantId}`;
const scope = (tenantId: string) =>
  and(eq(gatewaySecrets.tenantId, tenantId), eq(gatewaySecrets.name, nameFor(tenantId)));

export class PostgresJianCloudStore implements CloudLinkStore {
  constructor(
    private readonly dependencies: {
      database: { db: LegacyJianDatabase };
      masterKeyring: MasterKeyring;
    },
  ) {}

  async read(
    tenantId: string,
    database: Pick<LegacyJianDatabase, 'select'> = this.dependencies.database.db,
  ) {
    const [saved] = await database
      .select({ envelope: gatewaySecrets.envelope })
      .from(gatewaySecrets)
      .where(scope(tenantId));
    if (!saved) return undefined;
    const clear = this.dependencies.masterKeyring.decryptCredential(
      tenantId,
      nameFor(tenantId),
      saved.envelope as CipherEnvelope,
    );
    try {
      return cloudGatewayLink.parse(JSON.parse(clear.toString('utf8')));
    } finally {
      clear.fill(0);
    }
  }

  async replace(tenantId: string, previousToken: string | undefined, value?: CloudGatewayLink) {
    const name = nameFor(tenantId);
    return this.dependencies.database.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`);
      if ((await this.read(tenantId, tx))?.token !== previousToken) return false;
      if (!value) {
        await tx.delete(gatewaySecrets).where(scope(tenantId));
        return true;
      }
      const envelope = this.dependencies.masterKeyring.encryptCredential(
        tenantId,
        name,
        JSON.stringify(value),
      );
      const [saved] = await tx
        .insert(gatewaySecrets)
        .values({ tenantId, name, envelope })
        .onConflictDoUpdate({
          target: gatewaySecrets.name,
          set: { envelope, updatedAt: new Date() },
          setWhere: eq(gatewaySecrets.tenantId, tenantId),
        })
        .returning({ name: gatewaySecrets.name });
      return !!saved;
    });
  }
}
