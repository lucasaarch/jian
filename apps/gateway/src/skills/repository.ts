import { type LibrarySkill, OPT_IN_SKILLS } from '@jian/contracts';
import { and, asc, eq, notInArray, sql } from 'drizzle-orm';
import type { Queryable } from '../storage/database.js';
import { profileSkillSettings, skills } from '../storage/schema.js';
import type { SkillLibraryState } from './builtin/index.js';

type Row = typeof skills.$inferSelect;

function toSkill(row: Row, enabled: boolean): LibrarySkill {
  return {
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    ...(row.origin ? { origin: row.origin } : {}),
    ...(row.writtenBy ? { writtenBy: row.writtenBy } : {}),
    ...(row.authorProfileId ? { authorProfileId: row.authorProfileId } : {}),
    ...(row.archived ? { archived: true } : {}),
    enabled: enabled && !row.archived,
    ...(row.sharedFrom ? { sharedFrom: row.sharedFrom } : {}),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function readSkillLibrary(
  db: Queryable,
  profileId: string,
  filter?: {
    query?: string;
    after?: string;
    name?: string;
    session?: string;
    enabledOnly?: boolean;
  },
): Promise<SkillLibraryState> {
  const [settings] = await db
    .select()
    .from(profileSkillSettings)
    .where(eq(profileSkillSettings.profileId, profileId));
  const disabled = settings?.disabled ?? [...OPT_IN_SKILLS];
  const off = new Set(disabled);
  const query = filter?.query?.trim() ?? '';
  const search = sql`to_tsvector('simple',name||' '||description) @@ plainto_tsquery('simple',${query})`;
  const rows = await db
    .select()
    .from(skills)
    .where(
      and(
        eq(skills.profileId, profileId),
        filter?.session || filter?.enabledOnly ? eq(skills.archived, false) : undefined,
        (filter?.session || filter?.enabledOnly) && disabled.length
          ? notInArray(skills.name, disabled)
          : undefined,
        filter?.name ? eq(skills.name, filter.name) : undefined,
        filter?.after ? sql`name > ${filter.after}` : undefined,
        query && !filter?.session
          ? sql`(${search} or position(lower(${query}) in lower(name||' '||description))>0)`
          : undefined,
      ),
    )
    .orderBy(
      ...(filter?.session
        ? [
            sql`exists(select 1 from session_loads l where l.session_id=${filter.session} and l.kind='skill' and l.name=skills.name) desc`,
            sql`ts_rank(to_tsvector('simple',name||' '||description),replace(plainto_tsquery('simple',${query})::text,' & ',' | ')::tsquery) desc`,
          ]
        : []),
      ...(filter ? [asc(skills.name)] : [asc(skills.createdAt), asc(skills.name)]),
    )
    .limit(filter ? 32 : 2147483647);
  return { skills: rows.map((row) => toSkill(row, !off.has(row.name))), disabled };
}

export async function writeDisabledSkills(
  db: Queryable,
  profileId: string,
  names: string[],
): Promise<void> {
  const disabled = [...new Set(names)];
  await db
    .insert(profileSkillSettings)
    .values({ profileId, disabled })
    .onConflictDoUpdate({ target: profileSkillSettings.profileId, set: { disabled } });
}
