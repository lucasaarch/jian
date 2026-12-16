import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type {
  GeneratedMedia,
  GeneratedMediaStore,
  MediaTurnScope,
} from '#gateway/core/media/generated-media.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { mediaAssets } from '#gateway/platform/database/schema.js';

export class PostgresGeneratedMediaStore<Mime extends string> implements GeneratedMediaStore<Mime> {
  constructor(
    private readonly db: LegacyJianDatabase,
    private readonly kind: 'image' | 'audio',
    private readonly types: readonly Mime[],
  ) {}

  private sourceKey(id: string) {
    return `generated-${this.kind}:${id}`;
  }

  async save(
    scope: MediaTurnScope,
    media: GeneratedMedia<Mime>,
    analysis?: string,
  ): Promise<string> {
    const id = randomUUID();
    await this.db.insert(mediaAssets).values({
      id,
      tenantId: scope.tenantId,
      profileId: scope.agentId,
      sessionId: scope.conversationId,
      runId: scope.runId,
      sourceKey: this.sourceKey(id),
      analysis,
      mimeType: media.mimeType,
      name: `Generated ${this.kind}`,
      data: Buffer.from(media.bytes).toString('base64'),
      bytes: media.bytes.byteLength,
    });
    return id;
  }

  async read(tenantId: string, id: string): Promise<GeneratedMedia<Mime> | undefined> {
    const [image] = await this.db
      .select({ data: mediaAssets.data, mimeType: mediaAssets.mimeType })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.tenantId, tenantId),
          eq(mediaAssets.id, id),
          eq(mediaAssets.sourceKey, this.sourceKey(id)),
          inArray(mediaAssets.mimeType, this.types),
        ),
      )
      .limit(1);
    const mimeType = this.types.find((value) => value === image?.mimeType);
    return image && mimeType ? { mimeType, bytes: Buffer.from(image.data, 'base64') } : undefined;
  }
}
