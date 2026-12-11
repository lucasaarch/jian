import { and, eq, inArray, sql } from 'drizzle-orm';
import type {
  GatewayDefaultsStore,
  GatewayDefaultsValues,
} from '../../core/settings/gateway-defaults.js';
import type { JianDatabase } from './postgres-database.js';
import { gatewaySettings } from './schema.js';

const conversationKey = 'default-conversation-model';
const searchKey = 'default-web-search-provider';

export class PostgresGatewayDefaultsStore implements GatewayDefaultsStore {
  private readonly db: JianDatabase;

  constructor({ database }: { database: { db: JianDatabase } }) {
    this.db = database.db;
  }

  async read(tenantId: string): Promise<GatewayDefaultsValues> {
    const rows = await this.db
      .select({ key: gatewaySettings.key, value: gatewaySettings.value })
      .from(gatewaySettings)
      .where(
        and(
          eq(gatewaySettings.tenantId, tenantId),
          inArray(gatewaySettings.key, [conversationKey, searchKey]),
        ),
      );
    return {
      conversationModel: (rows.find(({ key }) => key === conversationKey)?.value ??
        null) as GatewayDefaultsValues['conversationModel'],
      webSearchProvider: (rows.find(({ key }) => key === searchKey)?.value ??
        null) as GatewayDefaultsValues['webSearchProvider'],
    };
  }

  async update(tenantId: string, changes: Partial<GatewayDefaultsValues>) {
    const values = [];
    const updatedAt = new Date();
    if (changes.conversationModel !== undefined) {
      values.push({
        tenantId,
        key: conversationKey,
        value: changes.conversationModel ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (changes.webSearchProvider !== undefined) {
      values.push({
        tenantId,
        key: searchKey,
        value: changes.webSearchProvider ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (values.length) {
      await this.db
        .insert(gatewaySettings)
        .values(values)
        .onConflictDoUpdate({
          target: [gatewaySettings.tenantId, gatewaySettings.key],
          set: { value: sql`excluded.value`, updatedAt },
        });
    }
    return this.read(tenantId);
  }
}
