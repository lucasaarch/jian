/**
 * Replays a tenant's durable Gateway change feed. PostgreSQL is the source of truth;
 * LISTEN/NOTIFY wakes readers, while replay cursors recover missed notices and let
 * clients reconnect to any replica.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '#gateway/database/default.js';
import { createGatewayWakeup } from '#gateway/database/notifications.js';
import type { GatewayChange } from '#gateway/features/events/changes.js';
import {
  conversationArtifacts,
  gatewayChangeEvents,
  gatewayEventCursors,
} from '#gateway/schema.js';

const replayPageSize = 64;
const heartbeatMs = 15_000;
const maxCursor = 9_223_372_036_854_775_807n;

type ReplayRow = GatewayChange & {
  high_water: string;
  replay_floor: string;
  cursor: string | null;
};
type FeedEvent =
  | { type: 'ready' | 'reset'; cursor: string }
  | {
      type: 'change';
      cursor: string;
      resource: GatewayChange['resource'];
      action: GatewayChange['action'];
      id?: string;
      agentId?: string;
      conversationId?: string;
      artifactId?: string;
      focusArtifact?: boolean;
      notice?: NonNullable<GatewayChange['notice']>;
    };

// Public feed contract

/** The generated Desktop client uses this schema for both active and legacy Gateway feeds. */
export const gatewayEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), cursor: z.string().regex(/^(0|[1-9][0-9]*)$/) }),
  z.object({ type: z.literal('reset'), cursor: z.string().regex(/^(0|[1-9][0-9]*)$/) }),
  z.object({
    type: z.literal('change'),
    cursor: z.string().regex(/^(0|[1-9][0-9]*)$/),
    resource: z.enum([
      'agents',
      'providers',
      'conversations',
      'artifacts',
      'usage',
      'memories',
      'defaults',
    ]),
    action: z.enum(['created', 'updated', 'deleted']),
    id: z.uuid().optional(),
    agentId: z.uuid().optional(),
    conversationId: z.uuid().optional(),
    artifactId: z.uuid().optional(),
    focusArtifact: z.boolean().optional(),
    notice: z.enum(['completed', 'waiting', 'failed']).optional(),
  }),
]);

// Replay and live delivery

/** Undefined starts at the live edge. Null marks an invalid cursor and requires a reset. */
function decodeCursor(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^\d{1,19}$/.test(value) || BigInt(value) > maxCursor) return null;
  return BigInt(value).toString();
}

/**
 * Read the bounds and the replay page in one snapshot so pruning cannot remove
 * rows between validating a cursor and fetching its changes. The floor is one
 * before the first retained event, since the cursor itself has already been seen.
 */
async function readReplayPage(
  database: Database,
  tenantId: string,
  after?: string,
  through?: string,
) {
  const { rows } = await database.db.execute<ReplayRow>(sql`
    WITH bounds AS (
      SELECT coalesce((SELECT cursor FROM ${gatewayEventCursors}
        WHERE tenant_id = ${tenantId}), 0) AS high_water,
        (SELECT cursor - 1 FROM ${gatewayChangeEvents}
          WHERE tenant_id = ${tenantId} ORDER BY cursor LIMIT 1) AS replay_floor
    )
    SELECT bounds.high_water::text, coalesce(bounds.replay_floor, bounds.high_water)::text
      AS replay_floor, page.cursor::text, page.resource, page.action, page.resource_id AS id,
      page.agent_id AS "agentId",
      coalesce(page.conversation_id, legacy_artifact.conversation_id) AS "conversationId",
      page.artifact_id AS "artifactId",
      page.focus_artifact AS "focusArtifact", page.notice
    FROM bounds
    LEFT JOIN LATERAL (
      SELECT cursor, resource, action, resource_id, agent_id, conversation_id, artifact_id,
        focus_artifact, notice
      FROM ${gatewayChangeEvents}
      WHERE tenant_id = ${tenantId}
        AND ${after ?? null}::bigint BETWEEN coalesce(bounds.replay_floor, bounds.high_water) AND bounds.high_water
        AND cursor > ${after ?? null}::bigint
        AND cursor <= coalesce(${through ?? null}::bigint, bounds.high_water)
      ORDER BY cursor LIMIT ${replayPageSize}
    ) page ON true
    LEFT JOIN ${conversationArtifacts} AS legacy_artifact
      ON page.resource = 'artifacts'
      AND legacy_artifact.tenant_id = ${tenantId}
      AND legacy_artifact.id = page.resource_id
    ORDER BY page.cursor
  `);
  const bounds = rows[0];
  if (!bounds) throw new Error('The Gateway event bounds were not returned.');

  return {
    highWater: bounds.high_water,
    replayFloor: bounds.replay_floor,
    changes: rows.filter((row): row is ReplayRow & { cursor: string } => row.cursor !== null),
  };
}

export async function* followGatewayEvents(
  database: Database,
  tenantId: string,
  lastEventId: string | undefined,
  signal: AbortSignal,
  includeDefaults: boolean,
): AsyncGenerator<FeedEvent | null> {
  let cursor = decodeCursor(lastEventId);
  let ready = false;
  let replayThrough: string | undefined;
  const wakeup = createGatewayWakeup(heartbeatMs);
  const unsubscribe = database.subscribeGatewayEvents(tenantId, wakeup.notify);

  try {
    while (!signal.aborted) {
      const { highWater, replayFloor, changes } = await readReplayPage(
        database,
        tenantId,
        cursor ?? undefined,
        replayThrough,
      );
      if (signal.aborted) return;

      if (cursor === undefined) {
        cursor = highWater;
        ready = true;
        yield { type: 'ready', cursor };
      } else if (
        cursor === null ||
        BigInt(cursor) < BigInt(replayFloor) ||
        BigInt(cursor) > BigInt(highWater)
      ) {
        cursor = highWater;
        ready = true;
        replayThrough = undefined;
        yield { type: 'reset', cursor };
      } else {
        // Pin the initial replay target so continuous writes cannot postpone `ready` indefinitely.
        if (!ready) replayThrough ??= highWater;
        for (const change of changes) {
          if (signal.aborted) return;
          // Older clients skip Defaults frames, but the stream still advances over those events.
          cursor = change.cursor;
          if (change.resource === 'defaults' && !includeDefaults) continue;
          // Artifact rows from early builds used a resource older Desktop clients do not know.
          // Recast them as conversation updates so those clients can still advance their cursor.
          const legacyArtifact = change.resource === 'artifacts';
          const conversationId = legacyArtifact
            ? (change.conversationId ?? change.id)
            : change.conversationId;
          const artifactId = legacyArtifact
            ? (change.artifactId ??
              (change.conversationId && change.id !== change.conversationId
                ? change.id
                : undefined))
            : change.artifactId;
          const resource = legacyArtifact ? 'conversations' : change.resource;
          const id = legacyArtifact ? conversationId : change.id;
          yield {
            type: 'change',
            cursor,
            resource,
            action: change.action,
            ...(id ? { id } : {}),
            ...(change.agentId ? { agentId: change.agentId } : {}),
            ...(conversationId ? { conversationId } : {}),
            ...(artifactId ? { artifactId } : {}),
            ...(change.focusArtifact && artifactId ? { focusArtifact: true } : {}),
            ...(change.notice ? { notice: change.notice } : {}),
          };
        }
        if (cursor !== (replayThrough ?? highWater)) continue;
        if (!ready) {
          ready = true;
          replayThrough = undefined;
          yield { type: 'ready', cursor };
          continue;
        }
      }

      // Recheck on heartbeat too, covering a missed notification.
      const notified = await wakeup.wait(signal);
      if (!notified && !signal.aborted) yield null;
    }
  } finally {
    unsubscribe();
  }
}
