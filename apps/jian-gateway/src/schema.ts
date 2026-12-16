/**
 * The active Gateway's PostgreSQL schema. Drizzle uses these declarations for queries and
 * migration generation. The jian namespace has its own migration history and can be created
 * in a database that still contains the previous Gateway's public tables.
 *
 * Agents belong to a tenant and store the current profile read by the application.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const jian = pgSchema('jian');
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const tenants = jian.table(
  'tenants',
  {
    id: text('id').primaryKey(),
    createdAt: createdAt(),
    agentSetupComplete: boolean('agent_setup_complete').notNull().default(false),
  },
  (table) => [check('tenants_id_format', sql`${table.id} ~ '^[a-z0-9]{1,48}$'`)],
);

const tenantId = () =>
  text('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export const agents = jian.table(
  'agents',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    instructions: text('instructions').notNull().default(''),
    avatar: text('avatar'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agents_tenant_created').on(table.tenantId, table.createdAt, table.id),
    // Spell out the data URL separator so drizzle-kit keeps the CHECK in one SQL statement.
    check(
      'agents_avatar_format',
      sql`${table.avatar} IS NULL OR ${table.avatar} LIKE 'bot:%' OR (
        octet_length(${table.avatar}) <= 100000 AND
        ${table.avatar} ~ ('^data:image/(jpeg|png|webp)' || chr(59) || 'base64,[A-Za-z0-9+/]+={0,2}$')
      )`,
    ),
  ],
);
