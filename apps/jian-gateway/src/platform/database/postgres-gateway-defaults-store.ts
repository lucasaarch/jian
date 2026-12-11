import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  defaultOpenAiImageModel,
  type ImageGenerationSelection,
} from '../../core/images/image-models.js';
import type {
  GatewayDefaultsStore,
  GatewayDefaultsValues,
} from '../../core/settings/gateway-defaults.js';
import type { JianDatabase } from './postgres-database.js';
import { gatewaySettings } from './schema.js';

const conversationKey = 'default-conversation-model';
const searchKey = 'default-web-search-provider';
const legacyImageAccountKey = 'default-image-generation-account';
const imageModelKey = 'default-image-generation-model';
const audioKey = 'default-audio-account';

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
          inArray(gatewaySettings.key, [
            conversationKey,
            searchKey,
            legacyImageAccountKey,
            imageModelKey,
            audioKey,
          ]),
        ),
      );
    const imageModel = rows.find(({ key }) => key === imageModelKey);
    const legacyAccount = rows.find(({ key }) => key === legacyImageAccountKey)?.value;
    const audioAccountId = rows.find(({ key }) => key === audioKey)?.value;
    return {
      conversationModel: (rows.find(({ key }) => key === conversationKey)?.value ??
        null) as GatewayDefaultsValues['conversationModel'],
      webSearchProvider: (rows.find(({ key }) => key === searchKey)?.value ??
        null) as GatewayDefaultsValues['webSearchProvider'],
      audioAccountId: typeof audioAccountId === 'string' ? audioAccountId : null,
      imageGenerationModel: imageModel
        ? (imageModel.value as ImageGenerationSelection | null)
        : typeof legacyAccount === 'string'
          ? { provider: 'openai', accountId: legacyAccount, modelId: defaultOpenAiImageModel }
          : null,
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
    if (changes.imageGenerationModel !== undefined) {
      values.push({
        tenantId,
        key: imageModelKey,
        value: changes.imageGenerationModel ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (changes.audioAccountId !== undefined) {
      values.push({
        tenantId,
        key: audioKey,
        value: changes.audioAccountId ?? sql`'null'::jsonb`,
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
