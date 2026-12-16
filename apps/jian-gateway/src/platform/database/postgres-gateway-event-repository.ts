import { sql } from 'drizzle-orm';
import type {
  GatewayChangeEvent,
  GatewayEventRepository,
} from '#gateway/core/events/gateway-events.js';
import type { LegacyDatabase } from '#gateway/platform/database/legacy-database.js';

const REPLAY_PAGE_SIZE = 64;

interface GatewayEventRow extends Record<string, unknown> {
  high_water: string;
  replay_floor: string;
  cursor: string | null;
  resource: GatewayChangeEvent['resource'] | null;
  action: GatewayChangeEvent['action'] | null;
  resource_id: string | null;
  agent_id: string | null;
  notice: GatewayChangeEvent['notice'] | null;
}

export class PostgresGatewayEventRepository implements GatewayEventRepository {
  private readonly database: LegacyDatabase;

  constructor({ database }: { database: LegacyDatabase }) {
    this.database = database;
  }

  subscribe(tenantId: string, wake: () => void): () => void {
    return this.database.subscribeGatewayEvents(tenantId, wake);
  }

  async read(tenantId: string, after?: string, through?: string) {
    // Read the retention bounds and the page in the same PostgreSQL snapshot.
    const { rows } = await this.database.db.execute<GatewayEventRow>(sql`
      WITH bounds AS (
        SELECT
          COALESCE((SELECT cursor FROM gateway_event_cursors WHERE tenant_id = ${tenantId}), 0)
            AS high_water,
          (SELECT cursor - 1 FROM gateway_change_events
            WHERE tenant_id = ${tenantId} ORDER BY cursor LIMIT 1) AS replay_floor
      )
      SELECT bounds.high_water::text, COALESCE(bounds.replay_floor, bounds.high_water)::text
        AS replay_floor, page.cursor::text, page.resource, page.action, page.resource_id, page.agent_id, page.notice
      FROM bounds
      LEFT JOIN LATERAL (
        SELECT cursor, resource, action, resource_id, agent_id, notice
        FROM gateway_change_events
        WHERE tenant_id = ${tenantId}
          AND ${after ?? null}::bigint BETWEEN COALESCE(bounds.replay_floor, bounds.high_water)
            AND bounds.high_water
          AND cursor > ${after ?? null}::bigint
          AND cursor <= COALESCE(${through ?? null}::bigint, bounds.high_water)
        ORDER BY cursor LIMIT ${REPLAY_PAGE_SIZE}
      ) page ON true
      ORDER BY page.cursor
    `);
    const bounds = rows[0];
    if (!bounds) throw new Error('Gateway event bounds were not returned by PostgreSQL.');
    const changes = rows.flatMap<GatewayChangeEvent>((row) =>
      row.cursor && row.resource && row.action
        ? [
            {
              type: 'change',
              cursor: row.cursor,
              resource: row.resource,
              action: row.action,
              ...(row.resource_id ? { id: row.resource_id } : {}),
              ...(row.agent_id ? { agentId: row.agent_id } : {}),
              ...(row.notice ? { notice: row.notice } : {}),
            },
          ]
        : [],
    );
    return { highWater: bounds.high_water, replayFloor: bounds.replay_floor, changes };
  }
}
