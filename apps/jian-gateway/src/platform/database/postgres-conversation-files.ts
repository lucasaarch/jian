import { and, desc, eq, sql } from 'drizzle-orm';
import type { ConversationScope } from '#gateway/core/llm/conversation-ports.js';
import type {
  ConversationFile,
  ConversationFiles,
} from '#gateway/core/media/conversation-files.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { mediaAssets as assets, messages } from '#gateway/platform/database/schema.js';

const metadata = {
  id: assets.id,
  name: assets.name,
  mimeType: assets.mimeType,
  bytes: assets.bytes,
  createdAt: assets.createdAt,
  key: assets.sourceKey,
};

function describe(
  row: Pick<typeof assets.$inferSelect, 'id' | 'name' | 'bytes' | 'mimeType' | 'createdAt'> & {
    key: string;
  },
): ConversationFile {
  return {
    id: row.id,
    name: row.name || 'Attachment',
    bytes: row.bytes,
    mimeType: row.mimeType,
    createdAt: row.createdAt.toISOString(),
    origin: row.key.startsWith('received:') ? 'received' : 'generated',
  };
}

// A failed or superseded attempt may have saved bytes without publishing them.
// Only expose generated files that appear in their producing turn's saved tool results.
export function visibleFiles(scope: ConversationScope) {
  return and(
    eq(assets.tenantId, scope.tenantId),
    eq(assets.profileId, scope.agentId),
    eq(assets.sessionId, scope.conversationId),
    eq(assets.held, false),
    sql`(${assets.sourceKey} = 'received:' || ${assets.id}::text or exists (
      select 1 from ${messages} m
      cross join lateral jsonb_path_query(
        case when m.content like '{"version":%' and m.content like '%"tool-result"%'
          then m.content::jsonb end,
        '$.message ? (@.role == "tool").content[*]'
      ) part
      where m.tenant_id = ${assets.tenantId} and m.profile_id = ${assets.profileId}
        and m.session_id = ${assets.sessionId} and m.run_id = ${assets.runId}
        and m.role = 'user' and part->>'type' = 'tool-result'
        and part->>'isError' is distinct from 'true'
        and (
          (${assets.sourceKey} = 'generated-image:' || ${assets.id}::text
            and part->>'toolName' = 'generate_image' and part->'output'->>'imageId' = ${assets.id}::text)
          or (${assets.sourceKey} = 'generated-audio:' || ${assets.id}::text
            and part->>'toolName' = 'generate_speech' and part->'output'->>'audioId' = ${assets.id}::text)
        )
    ))`,
  );
}

export class PostgresConversationFiles implements ConversationFiles {
  constructor(private readonly db: LegacyJianDatabase) {}
  async list(scope: ConversationScope, offset: number, limit: number) {
    const rows = await this.db
      .select(metadata)
      .from(assets)
      .where(visibleFiles(scope))
      .orderBy(desc(assets.createdAt), desc(assets.id))
      .offset(offset)
      .limit(limit);
    return rows.map(describe);
  }
  async describe(scope: ConversationScope, id: string) {
    const [row] = await this.db
      .select({ ...metadata, analysis: assets.analysis })
      .from(assets)
      .where(and(visibleFiles(scope), eq(assets.id, id)))
      .limit(1);
    if (row) return { ...describe(row), analysis: row.analysis };
  }
  async read(scope: ConversationScope, id: string) {
    const [row] = await this.db
      .select({ ...metadata, data: assets.data, analysis: assets.analysis })
      .from(assets)
      .where(and(visibleFiles(scope), eq(assets.id, id)))
      .limit(1);
    if (row) return { ...describe(row), data: row.data, analysis: row.analysis };
  }
}
