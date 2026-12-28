import {
  edgeInputSchema,
  evidenceSchema,
  graphQuerySchema,
  MEMORY_LINK_LIMIT,
  MEMORY_PROJECT_LIMIT,
  type Memory,
  mapQuerySchema,
  memoryEditSchema,
  memoryKeySchema,
  memoryProjectsSchema,
  memorySchema,
  mergeSchema,
  resolutionSchema,
} from '@jian/contracts';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { closeMatches, rankMemories, terms, trustedAssociation } from '../context/build.js';
import { type Clock, nowIso } from '../core/clock.js';
import { assertFound, GatewayError } from '../core/errors.js';
import { recordEvent } from '../core/events.js';
import type { ProfileReader } from '../profiles/port.js';
import type { SessionReader } from '../sessions/port.js';
import type { Queryable, Store } from '../storage/database.js';
import { authorizeEvidence, suppress } from './consolidate.js';
import {
  conflicts,
  expand,
  graph,
  history,
  memoryMap,
  recalls,
  recordRecalls,
  rows,
  type Trace,
} from './graph.js';
import {
  addEvidence,
  connect,
  dispute,
  erase,
  merge,
  refreshDisputes,
  resolve,
  snapshot,
  sourceOf,
} from './knowledge.js';
import {
  addLink,
  countProjects,
  findMemory,
  linksOf,
  listMemories,
  memoryId,
  removeLink,
  searchMemories,
  setProjects,
  withLinks,
  writeMemory,
} from './repository.js';

export class Memories {
  constructor(
    private readonly store: Store,
    private readonly profiles: ProfileReader,
    private readonly sessions: SessionReader,
    private readonly clock: Clock = Date.now,
  ) {}

  async memories(profileId: string) {
    await this.profiles.profile(profileId);
    return withLinks(this.store.db, profileId, await listMemories(this.store.db, profileId));
  }

  /** Whatever mentions any of the words, newest first, with what each one is linked to. */
  async search(profileId: string, query: string, limit = 30) {
    await this.profiles.profile(profileId);
    const words = [...terms(query)].slice(0, 12);
    if (query.trim() && !words.length) return [];
    const found = words.length
      ? await searchMemories(this.store.db, profileId, words, limit)
      : await listMemories(this.store.db, profileId, limit);

    return withLinks(
      this.store.db,
      profileId,
      found.filter(
        (m) =>
          !m.disputed && !m.validUntil && (!m.validFrom || Date.parse(m.validFrom) <= this.clock()),
      ),
    );
  }

  async readForRun(
    run: { id: string; profileId: string },
    query: string,
    at?: string,
    key?: string,
  ) {
    const topic = query.trim();
    let direct: Memory[];
    if (key) {
      const item = await this.get(run.profileId, key);
      direct =
        item.disputed ||
        item.validUntil ||
        (item.validFrom && Date.parse(item.validFrom) > this.clock())
          ? []
          : [item];
    } else if (at) {
      direct = (await this.browse(run.profileId, { q: topic, validAt: at })).nodes.slice(0, 30);
    } else if (topic) {
      const matches = await searchMemories(
        this.store.db,
        run.profileId,
        [...terms(topic)].slice(0, 24),
        100,
        {},
      );
      const ranked = closeMatches(rankMemories(topic, matches)).slice(0, 24);
      direct = await withLinks(
        this.store.db,
        run.profileId,
        ranked.map(({ memory }) => memory),
      );
    } else {
      direct = await this.search(run.profileId, topic);
    }
    const traces: Trace[] = direct.map((m) => ({
      key: m.key,
      version: m.version,
      reason: at ? 'Historical search' : key || topic ? 'Memory search' : 'Recent memories',
      path: [],
    }));
    const results: Array<Memory & { via?: string[] }> = direct;
    const directCount = direct.length;
    if (!at && !key && topic && direct.length) {
      const seeds = direct.slice(0, 6);
      for (const { memory, path } of await expand(this.store.db, run.profileId, seeds)) {
        if (!trustedAssociation(path) || results.some((entry) => entry.key === memory.key))
          continue;
        results.push({
          ...memory,
          via: path.map((edge) => [edge.source, edge.relation, edge.target].join(' ')),
        });
        traces.push({
          key: memory.key,
          version: memory.version,
          reason: 'Connected to a search result',
          path,
        });
        if (results.length === directCount + 3) break;
      }
    }
    if (traces.length) await recordRecalls(this.store, run, traces, Boolean(at));
    return results;
  }

  /**
   * The owner rewriting a memory from the panel. It is a new version like any other, against
   * the version the owner read, and it no longer points at the conversation that first wrote it.
   */
  async edit(profileId: string, key: unknown, input: unknown) {
    const memoryKey = memoryKeySchema.parse(key);
    const edit = memoryEditSchema.parse(input);

    await this.profiles.profile(profileId);
    assertFound(await findMemory(this.store.db, profileId, memoryKey), 'Memory');

    return this.remember(profileId, { key: memoryKey, ...edit });
  }

  /**
   * Two memories recalled together from now on: when one is relevant to a request, the other
   * comes with it. Both must exist, and a memory holds a bounded number of links.
   */
  async link(profileId: string, key: unknown, linkedKey: unknown) {
    const a = memoryKeySchema.parse(key);
    const b = memoryKeySchema.parse(linkedKey);

    if (a === b) throw new GatewayError(400, 'A memory cannot be linked to itself');

    return this.store.transaction(profileId, async (tx) => {
      await this.profiles.profile(profileId, tx);
      const memory = assertFound(await findMemory(tx, profileId, a), 'Memory');
      assertFound(await findMemory(tx, profileId, b), 'Memory');
      const links = await linksOf(tx, profileId, [a, b]);

      if (!links.get(a)?.includes(b)) {
        for (const side of [a, b]) {
          if ((links.get(side)?.length ?? 0) >= MEMORY_LINK_LIMIT) {
            throw new GatewayError(
              409,
              `${side} already has ${MEMORY_LINK_LIMIT} links; unlink one first`,
            );
          }
        }

        await addLink(tx, profileId, a, b);
        await recordEvent(tx, this.clock, profileId, 'memory.linked', { keys: [a, b] });
      }

      return (await withLinks(tx, profileId, [memory]))[0] as Memory;
    });
  }

  async unlink(profileId: string, key: unknown, linkedKey: unknown) {
    const a = memoryKeySchema.parse(key);
    const b = memoryKeySchema.parse(linkedKey);

    return this.store.transaction(profileId, async (tx) => {
      await this.profiles.profile(profileId, tx);
      const memory = assertFound(await findMemory(tx, profileId, a), 'Memory');

      await removeLink(tx, profileId, a, b);
      await recordEvent(tx, this.clock, profileId, 'memory.unlinked', { keys: [a, b] });

      return (await withLinks(tx, profileId, [memory]))[0] as Memory;
    });
  }

  /**
   * Pins a memory to exactly these projects: conversations in them recall it first. Every
   * project must belong to this profile, so one profile can never name another's.
   */
  async setProjects(profileId: string, key: unknown, input: unknown) {
    const memoryKey = memoryKeySchema.parse(key);
    const ids = [...new Set(memoryProjectsSchema.parse(input).projectIds)].slice(
      0,
      MEMORY_PROJECT_LIMIT,
    );

    return this.store.transaction(profileId, async (tx) => {
      await this.profiles.profile(profileId, tx);
      const memory = assertFound(await findMemory(tx, profileId, memoryKey), 'Memory');

      if ((await countProjects(tx, profileId, ids)) !== ids.length) {
        throw new GatewayError(404, 'Project not found');
      }

      await setProjects(tx, profileId, memoryKey, ids);
      await recordEvent(tx, this.clock, profileId, 'memory.projects', {
        key: memoryKey,
        projectIds: ids,
      });

      return (await withLinks(tx, profileId, [memory]))[0] as Memory;
    });
  }

  async remember(
    profileId: string,
    input: unknown,
    sessionId?: string,
    runId?: string,
    sharedFrom?: Memory['sharedFrom'],
  ) {
    const { expectedVersion, connections, sourceRunId, distinctFrom, change, ...data } =
      memorySchema.parse(input);

    return this.store.transaction(profileId, async (tx) => {
      await this.profiles.profile(profileId, tx);

      const session = sessionId ? await this.sessions.session(profileId, sessionId, tx) : undefined;
      const learning = session?.channel === 'learning';
      if (learning && runId) {
        const [valid] = await rows(
          tx,
          sql`select 1 from runs u where u.profile_id=${profileId} and u.id=${runId} and u.session_id=${sessionId}
       and not exists(select 1 from events e where e.profile_id=u.profile_id and e.type='memory.forgotten' and e.created_at>=u.created_at)`,
        );
        if (!valid)
          throw new GatewayError(
            409,
            'A memory was forgotten during this review. Discard the stale review.',
          );
      }
      const old = await findMemory(tx, profileId, data.key);
      // A graph-only review may enrich an assigned legacy node without inventing a source.
      if (
        learning &&
        !sourceRunId &&
        runId &&
        old &&
        old.version === expectedVersion &&
        old.content === data.content &&
        !change &&
        !connections?.length
      ) {
        const [held] = await rows(
          tx,
          sql`select 1 from learning_review_items i join memories m on m.profile_id=${profileId} and m.generation=i.generation and i.version=m.version where i.review_id=${runId} and i.read_at is not null and i.outcome is null and m.key=${data.key}`,
        );
        if (!held) throw new GatewayError(409, 'Read the assigned memory first');
        // Reclassifying a memory as an instruction requires owner evidence.
        if (data.kind === 'preference' && old.kind !== 'preference')
          throw new GatewayError(403, 'A new preference needs evidence from the owner');
        const aliases = [...new Set([...(old.aliases ?? []), ...(data.aliases ?? [])])];
        if (aliases.length > 24) throw new GatewayError(409, 'Review alias overlap');
        const next = {
          ...old,
          aliases,
          kind: data.kind ?? old.kind,
          version: old.version + 1,
          updatedAt: nowIso(this.clock),
          validFrom: nowIso(this.clock),
        };
        if (next.kind === old.kind && aliases.length === old.aliases?.length) return old;
        if (!(await writeMemory(tx, next, expectedVersion)))
          throw new GatewayError(409, 'Memory changed');
        await snapshot(tx, next, { learning: true, sessionId: old.sourceSessionId }, true);
        await tx.execute(
          sql`insert into learning_changes(review_id,kind,name,version,reason) values(${runId},'memory',${old.key},${next.version},'Updated classification or aliases')`,
        );
        await recordEvent(tx, this.clock, profileId, 'memory.updated', {
          key: old.key,
          version: next.version,
        });
        return next;
      }
      const authorized = learning
        ? await authorizeEvidence(tx, profileId, runId, sourceRunId, data.key, data.content, change)
        : true;
      const source = await sourceOf(
        tx,
        profileId,
        sessionId,
        learning ? (sourceRunId ?? runId) : runId,
      );
      source.learning = learning;
      const sourceSessionId = source.sessionId;

      if (sharedFrom && old) {
        if (old.content === data.content && !old.validUntil && !old.disputed) return old;
        throw new GatewayError(409, 'A different memory uses that key. No copy was made.');
      }
      if ((old?.version ?? 0) !== expectedVersion) {
        throw new GatewayError(409, 'Memory version changed; reload before editing');
      }

      if (
        learning &&
        connections?.some((c) => c.relation === 'supersedes') &&
        change !== 'correction'
      )
        throw new GatewayError(409, 'A replacement needs explicit correction');
      if (!authorized && (old || data.kind === 'preference' || connections?.length)) {
        throw new GatewayError(
          403,
          'External evidence cannot change existing knowledge or preferences',
        );
      }
      if (!old && change === 'uncertain')
        throw new GatewayError(400, 'Use an existing memory key for review');
      if (data.validFrom && Date.parse(data.validFrom) > this.clock())
        throw new GatewayError(
          400,
          'A future commitment belongs in the content. Use its date of observation for validFrom.',
        );
      if (old?.validUntil)
        throw new GatewayError(409, 'Update the current successor of this memory');
      if (!old) {
        const [same] = await rows<{ key: string }>(
          tx,
          sql`select key from memories where profile_id=${profileId} and md5(lower(trim(content)))=md5(lower(trim(${data.content}))) and lower(trim(content))=lower(trim(${data.content})) and valid_until is null limit 1`,
        );
        if (same && same.key !== distinctFrom) {
          const existing = assertFound(await findMemory(tx, profileId, same.key), 'Memory');
          if (sharedFrom) return existing;
          await addEvidence(tx, existing, source);
          for (const connection of connections ?? [])
            if (connection.target !== existing.key)
              await connect(tx, profileId, existing.key, connection, source);
          await recordEvent(tx, this.clock, profileId, 'memory.updated', {
            key: existing.key,
            version: existing.version,
          });
          return existing;
        }
      }
      if (distinctFrom || old)
        await tx.execute(
          sql`delete from memory_conflicts where profile_id=${profileId} and key=${distinctFrom ?? data.key} and reason='Possible duplicate' and proposal=${data.content}`,
        );
      // A supplement may append evidence, but only an explicit correction may replace it.
      const losesContent =
        learning && old && change !== 'correction' && !data.content.includes(old.content);
      if (old && (change === 'uncertain' || losesContent)) {
        await dispute(tx, old, data.content, source);
        if (learning)
          await tx.execute(sql`insert into learning_changes(review_id,kind,name,version,reason)
          values(${runId},'memory',${old.key},${old.version},'Pending owner review in Memories') on conflict do nothing`);
        await recordEvent(tx, this.clock, profileId, 'memory.updated', {
          key: old.key,
          version: old.version,
        });
        return { ...old, disputed: true };
      }
      if (old && change === 'confirm') {
        await addEvidence(tx, old, source);
        for (const connection of connections ?? [])
          await connect(tx, profileId, old.key, connection, source);
        await recordEvent(tx, this.clock, profileId, 'memory.updated', {
          key: old.key,
          version: old.version,
        });
        return old;
      }
      const memory: Memory = {
        ...data,
        ...(sharedFrom || old?.sharedFrom ? { sharedFrom: sharedFrom ?? old?.sharedFrom } : {}),
        title: data.title ?? old?.title ?? data.key.replace(/[-_]/g, ' '),
        kind: data.kind ?? old?.kind ?? 'fact',
        importance: data.importance ?? old?.importance ?? 0.5,
        aliases: [...new Set((data.aliases ?? old?.aliases ?? []).map((alias) => alias.trim()))],
        createdAt: old?.createdAt ?? nowIso(this.clock),
        validFrom: data.validFrom ?? nowIso(this.clock),
        id: memoryId(profileId, data.key),
        profileId,
        version: expectedVersion + 1,
        sourceSessionId,
        updatedAt: nowIso(this.clock),
      };

      // The row can only have moved on under a writer outside this profile's lock; the guard
      // is the table's, so the answer is the conflict either way.
      const written = await writeMemory(tx, memory, expectedVersion);

      if (!written) {
        throw new GatewayError(409, 'Memory version changed; reload before editing');
      }

      if (learning)
        await tx.execute(
          sql`insert into learning_changes(review_id,kind,name,version,reason) values(${runId},'memory',${memory.key},${memory.version},${change ?? 'learned'}) on conflict do nothing`,
        );
      await snapshot(tx, memory, source);
      for (const connection of connections ?? [])
        await connect(tx, profileId, data.key, connection, source);
      await recordEvent(tx, this.clock, profileId, 'memory.updated', {
        key: memory.key,
        version: memory.version,
        sourceSessionId,
      });

      return assertFound(await findMemory(tx, profileId, data.key), 'Memory');
    });
  }

  /**
   * Takes a memory off the shelf, with its links. The owner does it to a wrong one, which an
   * agent would otherwise repeat in every new session; the agent does it to one it outgrew.
   */
  async forget(profileId: string, key: unknown) {
    const memoryKey = memoryKeySchema.parse(key);

    return this.store.transaction(profileId, async (tx) => {
      await this.profiles.profile(profileId, tx);

      const memory = assertFound(await findMemory(tx, profileId, memoryKey), 'Memory');

      await suppress(tx, profileId, memoryKey, nowIso(this.clock));
      await erase(tx, profileId, memoryKey);

      await recordEvent(tx, this.clock, profileId, 'memory.forgotten', {
        key: memory.key,
        version: memory.version,
      });

      return memory;
    });
  }

  async suggest(key: string, profileId: string, content: string, runId: string) {
    return this.modify(profileId, async (tx) => {
      const current = assertFound(await findMemory(tx, profileId, key), 'Memory');
      const source = await sourceOf(tx, profileId, undefined, runId);
      await dispute(tx, current, content, source, undefined, 'Possible duplicate');
      return key;
    });
  }
  async map(p: string, input: unknown) {
    await this.profiles.profile(p);
    return memoryMap(this.store.db, p, mapQuerySchema.parse(input));
  }
  async browse(p: string, input: unknown, timeline = false) {
    await this.profiles.profile(p);
    return graph(this.store.db, p, graphQuerySchema.parse(input), timeline);
  }
  async get(p: string, key: string) {
    const memory = assertFound(
      await findMemory(this.store.db, p, memoryKeySchema.parse(key)),
      'Memory',
    );
    return assertFound((await withLinks(this.store.db, p, [memory]))[0], 'Memory');
  }
  history(p: string, key: string) {
    return history(this.store.db, p, memoryKeySchema.parse(key));
  }
  async evidence(p: string, key: string) {
    await this.get(p, key);
    const list = await rows<{ createdAt: string }>(
      this.store.db,
      sql`select version,origin,session_id as "sessionId",run_id as "runId",message_id as "messageId",created_at as "createdAt" from memory_evidence where profile_id=${p} and key=${key} order by created_at desc limit 100`,
    );
    return list.map((row) =>
      evidenceSchema.parse({
        ...Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)),
        createdAt: new Date(row.createdAt).toISOString(),
      }),
    );
  }
  recalls(p: string, by: { key: string } | { runId: string }) {
    return recalls(this.store.db, p, by);
  }
  conflicts(p: string, input: unknown) {
    return conflicts(this.store.db, p, graphQuerySchema.parse(input).cursor);
  }
  private async modify(p: string, action: (tx: Queryable) => Promise<string>) {
    return this.store.transaction(p, async (tx) => {
      await this.profiles.profile(p, tx);
      const key = await action(tx);
      const memory = assertFound(await findMemory(tx, p, key), 'Memory');
      await recordEvent(tx, this.clock, p, 'memory.updated', { key, version: memory.version });
      return assertFound((await withLinks(tx, p, [memory]))[0], 'Memory');
    });
  }
  edge(p: string, input: unknown, sessionId?: string, reviewId?: string) {
    const { source, ...link } = edgeInputSchema.parse(input);
    return this.modify(p, async (tx) => {
      const session = sessionId ? await this.sessions.session(p, sessionId, tx) : undefined;
      if (session?.channel === 'learning') {
        const [allowed] = await rows<{ version: number }>(
          tx,
          sql`select m.version from learning_review_items i join runs r on r.id=i.review_id join memories m on m.profile_id=r.profile_id and m.generation=i.generation and m.version=i.version and i.item='memory:'||m.key where i.review_id=${reviewId ?? null} and r.profile_id=${p} and r.session_id=${sessionId} and m.key in (${source},${link.target}) and i.read_at is not null and i.outcome is null and not m.disputed and m.valid_until is null`,
        );
        if (!allowed || link.relation === 'supersedes')
          throw new GatewayError(
            409,
            'Read the current assigned node before linking. Replacements need explicit evidence.',
          );
        await tx.execute(
          sql`insert into learning_changes(review_id,kind,name,version,reason) select ${reviewId},'connection',key,version,${`${link.relation} → ${link.target}`} from memories where profile_id=${p} and key=${source} on conflict do nothing`,
        );
      }
      await connect(tx, p, source, link, { sessionId, learning: session?.channel === 'learning' });
      return source;
    });
  }
  removeEdge(p: string, id: string) {
    return this.modify(p, async (tx) => {
      const [item] = await rows<{ key: string; target: string; relation: string }>(
        tx,
        sql`update memory_edges set valid_until=now() where profile_id=${p} and id=${z.uuid().parse(id)} and valid_until is null returning a_key as key,b_key as target,relation`,
      );
      const e = assertFound(item, 'Connection');
      if (e.relation === 'contradicts') {
        await tx.execute(
          sql`delete from memory_conflicts where profile_id=${p} and key=${e.target} and other=${e.key} and reason='Contradiction'`,
        );
        await refreshDisputes(tx, p);
      }
      if (e.relation === 'supersedes') {
        await tx.execute(
          sql`update memories set valid_until=null where profile_id=${p} and key=${e.target}`,
        );
        await tx.execute(
          sql`update memory_revisions r set valid_until=null from memories m where m.profile_id=${p} and m.key=${e.target} and r.profile_id=m.profile_id and r.key=m.key and r.version=m.version`,
        );
      }
      return e.key;
    });
  }
  merge(p: string, input: unknown) {
    return this.modify(p, (tx) => merge(tx, p, mergeSchema.parse(input), nowIso(this.clock)));
  }
  resolve(p: string, id: string, input: unknown) {
    return this.modify(p, (tx) =>
      resolve(tx, p, z.uuid().parse(id), resolutionSchema.parse(input), nowIso(this.clock)),
    );
  }
}
