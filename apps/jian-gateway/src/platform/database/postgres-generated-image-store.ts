import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  type GeneratedImage,
  type GeneratedImageStore,
  generatedImageTypes,
  type ImageTurnScope,
} from '../../core/images/generate-image.js';
import type { JianDatabase } from './postgres-database.js';
import { mediaAssets } from './schema.js';

const sourceKey = (id: string) => `generated-image:${id}`;

export class PostgresGeneratedImageStore implements GeneratedImageStore {
  private readonly db: JianDatabase;

  constructor({ database }: { database: { db: JianDatabase } }) {
    this.db = database.db;
  }

  async save(scope: ImageTurnScope, image: GeneratedImage): Promise<string> {
    const id = randomUUID();
    await this.db.insert(mediaAssets).values({
      id,
      tenantId: scope.tenantId,
      profileId: scope.agentId,
      sessionId: scope.conversationId,
      runId: scope.runId,
      sourceKey: sourceKey(id),
      mimeType: image.mimeType,
      name: 'Generated image',
      data: Buffer.from(image.bytes).toString('base64'),
      bytes: image.bytes.byteLength,
    });
    return id;
  }

  async read(tenantId: string, id: string): Promise<GeneratedImage | undefined> {
    const [image] = await this.db
      .select({ data: mediaAssets.data, mimeType: mediaAssets.mimeType })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.tenantId, tenantId),
          eq(mediaAssets.id, id),
          eq(mediaAssets.sourceKey, sourceKey(id)),
          inArray(mediaAssets.mimeType, generatedImageTypes),
        ),
      )
      .limit(1);
    const mimeType = generatedImageTypes.find((value) => value === image?.mimeType);
    return image && mimeType ? { mimeType, bytes: Buffer.from(image.data, 'base64') } : undefined;
  }
}
