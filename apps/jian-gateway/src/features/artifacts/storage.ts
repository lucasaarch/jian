/** Persist conversation artifacts and append-only source versions under tenant scope. */
import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { config } from '#gateway/config.js';
import { db } from '#gateway/database/default.js';
import type { ConversationScope } from '#gateway/features/conversations/turn-state.js';
import { lockWritableTurn } from '#gateway/features/conversations/turn-state.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import type { ToolExecutionContext } from '#gateway/features/runtime/tools.js';
import { conversationArtifacts, conversationArtifactVersions } from '#gateway/schema.js';
import { artifactDocument } from './document.js';
import type { ArtifactSummary, ArtifactType, ArtifactVersion } from './protocol.js';
import { artifactSource } from './runtime.js';

type ArtifactRow = typeof conversationArtifacts.$inferSelect;

function artifactScope(scope: ConversationScope, artifactId?: string) {
  return and(
    eq(conversationArtifacts.tenantId, scope.tenantId),
    eq(conversationArtifacts.agentId, scope.agentId),
    eq(conversationArtifacts.conversationId, scope.conversationId),
    ...(artifactId ? [eq(conversationArtifacts.id, artifactId)] : []),
  );
}

function summary(row: ArtifactRow): ArtifactSummary {
  return {
    id: row.id,
    conversationId: row.conversationId,
    title: row.title,
    type: row.type,
    visibility: row.visibility,
    version: row.version,
    publicPath:
      row.visibility === 'public' && row.publicToken
        ? `/v1/public-artifacts/${row.publicToken}`
        : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function findArtifact(scope: ConversationScope, artifactId: string) {
  const [row] = await db
    .select()
    .from(conversationArtifacts)
    .where(artifactScope(scope, artifactId))
    .limit(1);
  return row;
}

export async function listConversationArtifacts(scope: ConversationScope) {
  const rows = await db
    .select()
    .from(conversationArtifacts)
    .where(artifactScope(scope))
    .orderBy(desc(conversationArtifacts.updatedAt), desc(conversationArtifacts.id));
  return rows.map(summary);
}

export async function readArtifactVersion(
  scope: ConversationScope,
  artifactId: string,
  version: number,
): Promise<ArtifactVersion | undefined> {
  const artifact = await findArtifact(scope, artifactId);
  if (!artifact) return undefined;

  const [row] = await db
    .select()
    .from(conversationArtifactVersions)
    .where(
      and(
        eq(conversationArtifactVersions.artifactId, artifactId),
        eq(conversationArtifactVersions.version, version),
      ),
    )
    .limit(1);
  if (!row) return undefined;

  return {
    artifactId,
    version: row.version,
    content: row.content,
    ...(artifact.type === 'react' ? { compiled: artifactSource(artifact.type, row.content) } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function readArtifactDocument(
  scope: ConversationScope,
  artifactId: string,
  version: number,
) {
  const artifact = await findArtifact(scope, artifactId);
  if (!artifact) return undefined;
  const [row] = await db
    .select()
    .from(conversationArtifactVersions)
    .where(
      and(
        eq(conversationArtifactVersions.artifactId, artifact.id),
        eq(conversationArtifactVersions.version, version),
      ),
    )
    .limit(1);
  if (!row) return undefined;

  return artifactDocument(artifact.type, artifact.title, row.content);
}

/** The agent's source write belongs to its live, owned turn and is replay-safe by tool id. */
export async function createConversationArtifact(
  turn: ToolExecutionContext,
  input: { title: string; type: ArtifactType; content: string },
) {
  artifactSource(input.type, input.content);

  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn)))
      return { error: 'The turn ended before the artifact was saved.' };
    const [existing] = await tx
      .select()
      .from(conversationArtifacts)
      .where(eq(conversationArtifacts.sourceToolId, turn.toolId))
      .limit(1);
    if (existing)
      return { artifactId: existing.id, title: existing.title, version: existing.version };

    const now = new Date();
    const id = randomUUID();
    const [row] = await tx
      .insert(conversationArtifacts)
      .values({
        id,
        tenantId: turn.tenantId,
        agentId: turn.agentId,
        conversationId: turn.conversationId,
        sourceToolId: turn.toolId,
        title: input.title,
        type: input.type,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!row) throw new Error('The artifact was not returned after insertion.');

    await tx.insert(conversationArtifactVersions).values({
      artifactId: id,
      version: 1,
      toolId: turn.toolId,
      content: input.content,
      createdAt: now,
    });
    await recordGatewayChange(tx, turn.tenantId, {
      resource: 'conversations',
      action: 'created',
      id: turn.conversationId,
      agentId: turn.agentId,
      conversationId: turn.conversationId,
      artifactId: id,
      focusArtifact: true,
    });
    return { artifactId: id, title: row.title, version: row.version };
  });
}

/** Update one artifact under a row lock so concurrent revisions receive distinct versions. */
export async function reviseConversationArtifact(
  turn: ToolExecutionContext,
  input: { artifactId: string; content: string; title?: string },
) {
  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn)))
      return { error: 'The turn ended before the artifact was saved.' };
    const [artifact] = await tx
      .select()
      .from(conversationArtifacts)
      .where(artifactScope(turn, input.artifactId))
      .for('update')
      .limit(1);
    if (!artifact) return { error: 'The artifact was not found in this conversation.' };
    artifactSource(artifact.type, input.content);

    const [row] = await tx
      .update(conversationArtifacts)
      .set({
        version: sql`${conversationArtifacts.version} + 1`,
        updatedAt: new Date(),
        ...(input.title ? { title: input.title } : {}),
      })
      .where(artifactScope(turn, artifact.id))
      .returning();
    if (!row) throw new Error('The artifact was not returned after revision.');

    await tx.insert(conversationArtifactVersions).values({
      artifactId: row.id,
      version: row.version,
      toolId: turn.toolId,
      content: input.content,
    });
    await recordGatewayChange(tx, turn.tenantId, {
      resource: 'conversations',
      action: 'updated',
      id: turn.conversationId,
      agentId: turn.agentId,
      conversationId: turn.conversationId,
      artifactId: row.id,
      focusArtifact: true,
    });
    return { artifactId: row.id, title: row.title, version: row.version };
  });
}

/** Rename an artifact without adding a source version. */
export async function renameConversationArtifact(
  turn: ToolExecutionContext,
  input: { artifactId: string; title: string },
) {
  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn)))
      return { error: 'The turn ended before the artifact was renamed.' };
    const [current] = await tx
      .select()
      .from(conversationArtifacts)
      .where(artifactScope(turn, input.artifactId))
      .for('update')
      .limit(1);
    if (!current) return { error: 'The artifact was not found in this conversation.' };
    if (current.title === input.title) return summary(current);

    const [row] = await tx
      .update(conversationArtifacts)
      .set({ title: input.title, updatedAt: new Date() })
      .where(artifactScope(turn, current.id))
      .returning();
    if (!row) throw new Error('The artifact was not returned after rename.');

    await recordGatewayChange(tx, turn.tenantId, {
      resource: 'conversations',
      action: 'updated',
      id: turn.conversationId,
      agentId: turn.agentId,
      conversationId: turn.conversationId,
      artifactId: row.id,
    });
    return summary(row);
  });
}

/** Delete one artifact and its version history under the active turn's scope. */
export async function deleteConversationArtifact(turn: ToolExecutionContext, artifactId: string) {
  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn)))
      return { error: 'The turn ended before the artifact was deleted.' };
    const [artifact] = await tx
      .select({ id: conversationArtifacts.id })
      .from(conversationArtifacts)
      .where(artifactScope(turn, artifactId))
      .for('update')
      .limit(1);
    if (!artifact) return { error: 'The artifact was not found in this conversation.' };

    await tx.delete(conversationArtifacts).where(artifactScope(turn, artifact.id));
    await recordGatewayChange(tx, turn.tenantId, {
      // Keep this as an update so older Desktops do not treat the conversation as deleted.
      resource: 'conversations',
      action: 'updated',
      id: turn.conversationId,
      agentId: turn.agentId,
      conversationId: turn.conversationId,
      artifactId: artifact.id,
    });
    return { artifactId: artifact.id, deleted: true };
  });
}

/** Public links are bearer secrets; revoking and re-enabling always rotates the token. */
export async function setConversationArtifactVisibility(
  scope: ConversationScope,
  artifactId: string,
  visibility: 'private' | 'public',
) {
  if (visibility === 'public' && config.TENANCY_MODE === 'local')
    return { error: 'Artifacts can be shared only from a remote Gateway.' };

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(conversationArtifacts)
      .where(artifactScope(scope, artifactId))
      .for('update')
      .limit(1);
    if (!current) return undefined;
    if (current.visibility === visibility) return summary(current);

    const [row] = await tx
      .update(conversationArtifacts)
      .set({
        visibility,
        publicToken: visibility === 'public' ? randomBytes(32).toString('base64url') : null,
        updatedAt: new Date(),
      })
      .where(artifactScope(scope, artifactId))
      .returning();
    if (row)
      await recordGatewayChange(tx, scope.tenantId, {
        resource: 'conversations',
        action: 'updated',
        id: scope.conversationId,
        agentId: scope.agentId,
        conversationId: scope.conversationId,
        artifactId: row.id,
      });
    return row ? summary(row) : undefined;
  });
}

/** Resolve only the latest version behind a currently active public token. */
export async function readPublishedArtifact(token: string) {
  if (config.TENANCY_MODE === 'local') return undefined;
  const [row] = await db
    .select({ artifact: conversationArtifacts, content: conversationArtifactVersions.content })
    .from(conversationArtifacts)
    .innerJoin(
      conversationArtifactVersions,
      and(
        eq(conversationArtifactVersions.artifactId, conversationArtifacts.id),
        eq(conversationArtifactVersions.version, conversationArtifacts.version),
      ),
    )
    .where(
      and(
        eq(conversationArtifacts.publicToken, token),
        eq(conversationArtifacts.visibility, 'public'),
      ),
    )
    .limit(1);
  if (!row) return undefined;

  return {
    type: row.artifact.type,
    title: row.artifact.title,
    document: artifactDocument(row.artifact.type, row.artifact.title, row.content),
  };
}
