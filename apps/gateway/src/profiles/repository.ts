import type { Profile } from '@jian/contracts';
import { identitySchema, profileRecordSchema } from '@jian/contracts';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Queryable } from '../storage/database.js';
import { profileRevisions, profiles } from '../storage/schema.js';

/** Old stored profiles and frozen revisions may still carry retired identity keys. */
export const storedProfileRecordSchema = profileRecordSchema
  .extend({
    instructions: z.string().optional(),
    identity: z.object(identitySchema.shape),
  })
  .transform(({ instructions: _legacy, ...profile }) => profile);

type Row = typeof profiles.$inferSelect;

/** Columns come back as dates and the contract speaks ISO strings; the parse is the boundary. */
function toProfile(row: Row): Profile {
  return storedProfileRecordSchema.parse({
    ...row,
    avatar: row.avatar ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function toRow(profile: Profile): typeof profiles.$inferInsert {
  return {
    ...profile,
    createdAt: new Date(profile.createdAt),
    updatedAt: new Date(profile.updatedAt),
  };
}

export async function findProfile(db: Queryable, id: string): Promise<Profile | null> {
  const [row] = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1);

  return row ? toProfile(row) : null;
}

export async function listProfiles(db: Queryable): Promise<Profile[]> {
  const rows = await db.select().from(profiles).orderBy(profiles.createdAt).limit(100);

  return rows.map(toProfile);
}

export async function insertProfile(db: Queryable, profile: Profile): Promise<void> {
  await db.insert(profiles).values(toRow(profile));
}

export async function updateProfileRow(db: Queryable, profile: Profile): Promise<void> {
  await db.update(profiles).set(toRow(profile)).where(eq(profiles.id, profile.id));
}

/** Every child row cascades from the foreign key; this is the one statement that removes them all. */
export async function deleteProfileRow(db: Queryable, id: string): Promise<void> {
  await db.delete(profiles).where(eq(profiles.id, id));
}

/** The whole document, so a run can read exactly the profile it froze. */
export async function insertRevision(db: Queryable, profile: Profile): Promise<void> {
  await db.insert(profileRevisions).values({
    profileId: profile.id,
    version: profile.version,
    document: profile,
    createdAt: new Date(profile.updatedAt),
  });
}

export async function listRevisions(db: Queryable, profileId: string) {
  const rows = await db
    .select()
    .from(profileRevisions)
    .where(eq(profileRevisions.profileId, profileId))
    .orderBy(desc(profileRevisions.version))
    .limit(50);

  return rows.map((row) => ({
    id: `${row.profileId}:${row.version}`,
    profileId: row.profileId,
    profile: storedProfileRecordSchema.parse(row.document),
    createdAt: row.createdAt.toISOString(),
  }));
}
