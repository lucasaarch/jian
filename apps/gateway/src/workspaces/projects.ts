import { eq } from 'drizzle-orm';
import type { Queryable } from '../storage/database.js';
import { projects } from '../storage/schema.js';

const normalize = (value: string) =>
  value
    .trim()
    .replace(/\/$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
const remote = (value: string) =>
  normalize(value).replace(/^(?:https?:\/\/|ssh:\/\/)?(?:git@)?([^/:]+)[:/]/, '$1/');

async function catalog(db: Queryable, profileId: string) {
  return db
    .select({ id: projects.id, name: projects.name, url: projects.repositoryUrl })
    .from(projects)
    .where(eq(projects.profileId, profileId));
}

type Entry = Awaited<ReturnType<typeof catalog>>[number];

function resolve(entries: Entry[], value: string) {
  const key = normalize(value);
  const exact = entries.filter((p) => normalize(p.name) === key || remote(p.url) === remote(value));
  const matches = exact.length
    ? exact
    : entries.filter((p) => normalize(p.name).split('/').at(-1) === key);
  return matches.length === 1 ? matches[0]?.id : undefined;
}

/** Resolve a known repository without guessing between owners with the same repository name. */
export async function identifyProject(db: Queryable, profileId: string, value: string) {
  return resolve(await catalog(db, profileId), value);
}

/** Only qualified references in the current request can seed automatic recall. */
export async function mentionedProjects(
  db: Queryable,
  profileId: string,
  input: string,
  repositories: string[] = [],
) {
  const refs = [
    ...repositories,
    ...(input.match(/(?<![\w.-])(?:https?:\/\/|ssh:\/\/|git@)?[\w.-]+(?:[:/][\w.-]+)+/gi) ?? []),
  ];
  if (!refs.length) return [];
  const entries = await catalog(db, profileId);
  if (!entries.length) return [];
  return [
    ...new Set(
      refs
        .map((ref) => resolve(entries, ref.replace(/[.,]+$/, '')))
        .filter((id): id is string => Boolean(id)),
    ),
  ].slice(0, 8);
}
