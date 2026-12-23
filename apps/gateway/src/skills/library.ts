import {
  archiveDecisionSchema,
  type BuiltinSkill,
  type LibrarySkill,
  type McpServer,
  type Skill,
  skillCreateSchema,
  skillEnabledSchema,
  skillPatchSchema,
  skillSchema,
} from '@jian/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { Clock } from '../core/clock.js';
import { GatewayError } from '../core/errors.js';
import { recordEvent } from '../core/events.js';
import { rows } from '../memories/graph.js';
import type { Queryable, Store } from '../storage/database.js';
import { skills } from '../storage/schema.js';
import { builtinSkillNames, builtinSkills, type SkillLibraryState } from './builtin/index.js';
import { readSkillLibrary, writeDisabledSkills } from './repository.js';

/** One more than the row holds: every change to what a skill says is a version of it. */
const nextVersion = sql`${skills.version} + 1`;

/** Each library is bound to one agent. The profile lock serializes imports, edits and capacity checks. */
type Proof = { review: string; source: string; topic: string; reason: string };
export class SkillLibrary {
  private async credit(tx: Queryable, proof: Proof, skill: LibrarySkill) {
    const [credited] = await rows(
      tx,
      sql`insert into learning_changes(review_id,kind,name,version,reason)
 select i.review_id,'skill',${skill.name},${skill.version},${proof.reason}
 from learning_review_items i join runs r on r.id=i.source_id join sessions s on s.id=r.session_id
 join learning_experiences e on e.id=r.id
 where i.review_id=${proof.review} and i.source_id=${proof.source} and i.read_at is not null and i.outcome is null and i.generation is null and r.profile_id=${this.profileId}
 and (s.channel='gateway' and r.call is null and r.subagent is null or exists(select 1 from contacts c where c.session_id=s.id and c.is_owner))
 and (e.priority=3 or exists(select 1 from learning_candidates c join runs u on u.id=c.source_id join sessions cs on cs.id=u.session_id
 where c.profile_id=r.profile_id and c.topic=${proof.topic.toLowerCase()} and c.kind='procedure' and c.validated and cs.channel='gateway'
 group by c.topic having bool_or(c.source_id=r.id) and (count(distinct u.session_id)>=2 or e.priority=2)))
 returning id`,
    );
    if (!credited)
      throw new GatewayError(
        409,
        'Keep this as a candidate until the owner directs it or independent conversations validate the method.',
      );
  }

  constructor(
    private readonly store: Store,
    readonly profileId: string,
    private readonly clock: Clock = Date.now,
  ) {}

  private change<T>(write: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.store.transaction(this.profileId, async (tx) => {
      const result = await write(tx);
      await recordEvent(tx, this.clock, this.profileId, 'skill.updated', {});
      return result;
    });
  }

  /** What a run is offered from: the skills, and the names switched off. */
  read(
    reader: Queryable = this.store.db,
    filter?: Parameters<typeof readSkillLibrary>[2],
  ): Promise<SkillLibraryState> {
    return readSkillLibrary(reader, this.profileId, filter);
  }

  async list(): Promise<LibrarySkill[]> {
    return [...(await this.read()).skills];
  }

  /**
   * The built-in skills with their instructions, which the owner cannot edit and so must be
   * able to read. `servers` decide the ones that teach MCP tools, as they do for a run.
   */
  async builtin(servers: readonly McpServer[]): Promise<BuiltinSkill[]> {
    const disabled = new Set((await this.read()).disabled);

    return builtinSkills(servers, { worktrees: true }).map((skill) => ({
      ...skill,
      enabled: !disabled.has(skill.name),
    }));
  }

  private async held(reader: Queryable, name: string, agent?: string): Promise<LibrarySkill> {
    const skill = (await this.read(reader, { name })).skills.find((item) => item.name === name);

    if (!skill) throw new GatewayError(404, `There is no skill named ${name}`);

    if (agent && skill.archived) throw new GatewayError(409, 'Archived skills are read-only');
    if (agent && !(skill.writtenBy === 'agent' && skill.authorProfileId === agent)) {
      throw new GatewayError(
        403,
        skill.writtenBy === 'agent'
          ? `${name} was written by another agent; ask the owner to change it`
          : `${name} was ${skill.origin ? 'imported' : 'written'} by the owner; ask them to change it`,
      );
    }

    return skill;
  }

  /** Written by the owner, or by the agent given as `agent`. */
  async create(
    input: unknown,
    agent?: string,
    sharedFrom?: LibrarySkill['sharedFrom'],
    proof?: Proof,
  ): Promise<LibrarySkill> {
    if (agent && agent !== this.profileId) throw new GatewayError(403, 'Wrong skill library');
    const skill = skillCreateSchema.parse(input);

    if (builtinSkillNames.has(skill.name)) {
      throw new GatewayError(409, `${skill.name} is a built-in skill of this gateway`);
    }

    return this.change(async (tx) => {
      const library = (await this.read(tx, sharedFrom ? undefined : { name: skill.name })).skills;

      if (sharedFrom) {
        const same = library.find((item) => item.instructions.trim() === skill.instructions.trim());
        if (same) return same;
        if (library.some((item) => item.name === skill.name))
          throw new GatewayError(
            409,
            'The destination already has a different skill with this name. Nothing was overwritten.',
          );
      }
      if (library.some((item) => item.name === skill.name)) {
        throw new GatewayError(409, `A skill named ${skill.name} exists; update it instead`);
      }

      const at = new Date(this.clock());

      await tx.insert(skills).values({
        ...skill,
        profileId: this.profileId,
        sharedFrom: sharedFrom ?? null,
        ...(agent ? { writtenBy: 'agent' as const, authorProfileId: agent } : {}),
        createdAt: at,
        updatedAt: at,
      });

      const created = await this.held(tx, skill.name);
      if (proof) await this.credit(tx, proof, created);
      return created;
    });
  }

  async update(name: string, input: unknown, agent?: string, proof?: Proof): Promise<LibrarySkill> {
    const { expectedVersion, ...patch } = skillPatchSchema.parse(input);

    return this.change(async (tx) => {
      const current = await this.held(tx, name, agent);
      if (expectedVersion !== undefined && current.version !== expectedVersion)
        throw new GatewayError(409, 'Skill changed. Reload it before editing.');
      if (!Object.keys(patch).length) throw new GatewayError(400, 'No changes supplied');
      await tx
        .update(skills)
        .set({ ...patch, version: nextVersion, updatedAt: new Date(this.clock()) })
        .where(and(eq(skills.name, name), eq(skills.profileId, this.profileId)));

      const saved = await this.held(tx, name);
      if (proof) await this.credit(tx, proof, saved);
      return saved;
    });
  }

  async archive(name: string, input: unknown) {
    const { expectedVersion, archive, proposal } = archiveDecisionSchema.parse(input);
    return this.change(async (tx) => {
      const current = await this.held(tx, name);
      if (current.version !== expectedVersion)
        throw new GatewayError(409, 'The skill changed. Review it again.');
      if (proposal) {
        const [saved] = await rows(
          tx,
          sql`update learning_proposals set decision=${archive ? 'approved' : 'rejected'} where id=${proposal} and profile_id=${this.profileId} and name=${name} and version=${expectedVersion} and decision is null returning id`,
        );
        if (!saved) throw new GatewayError(409, 'Proposal already resolved or no longer available');
        if (!archive) return current;
      }
      await tx
        .update(skills)
        .set({ archived: archive })
        .where(and(eq(skills.name, name), eq(skills.profileId, this.profileId)));
      return this.held(tx, name);
    });
  }

  /** Its name leaves the switched-off list too, or a later skill of that name would start off. */
  async remove(name: string, agent?: string): Promise<void> {
    await this.store.transaction(this.profileId, async (tx) => {
      await this.held(tx, name, agent);
      await tx
        .delete(skills)
        .where(and(eq(skills.name, name), eq(skills.profileId, this.profileId)));

      const { disabled } = await this.read(tx);

      if (disabled.includes(name)) {
        await writeDisabledSkills(
          tx,
          this.profileId,
          disabled.filter((item) => item !== name),
        );
      }
    });
  }

  /** One switch for a built-in skill and a library one, for this agent. */
  async setEnabled(name: string, input: unknown): Promise<{ name: string; enabled: boolean }> {
    const { enabled } = skillEnabledSchema.parse(input);

    return this.change(async (tx) => {
      const library = await this.read(tx);

      if (!builtinSkillNames.has(name) && !library.skills.some((item) => item.name === name)) {
        throw new GatewayError(404, `There is no skill named ${name}`);
      }

      await writeDisabledSkills(
        tx,
        this.profileId,
        enabled ? library.disabled.filter((item) => item !== name) : [...library.disabled, name],
      );

      return { name, enabled };
    });
  }

  /**
   * Adds what the owner imported. One that shares a name with a library skill replaces it,
   * whoever wrote that one: an import is the owner's, and so is the skill from then on. It was
   * last changed when it was imported, to the millisecond, so a later `updatedAt` means someone
   * edited it here.
   */
  async addImported(input: Skill[]): Promise<LibrarySkill[]> {
    // A document from a repository: its name and sizes are checked here, as a typed one's are.
    const imported = input.map((skill) => skillSchema.parse(skill));

    return this.change(async (tx) => {
      const names = new Set(imported.map((skill) => skill.name));
      const at = new Date(this.clock());

      for (const { name, description, instructions, origin } of imported) {
        const written = {
          description,
          instructions,
          origin: origin ?? null,
          writtenBy: null,
          updatedAt: origin ? new Date(origin.importedAt) : at,
        };

        await tx
          .insert(skills)
          .values({
            profileId: this.profileId,
            name,
            ...written,
            authorProfileId: null,
            createdAt: at,
          })
          .onConflictDoUpdate({
            target: [skills.profileId, skills.name],
            set: { ...written, sharedFrom: null, authorProfileId: null, version: nextVersion },
          });
      }

      return (await this.read(tx)).skills.filter((skill) => names.has(skill.name));
    });
  }

  /**
   * Replaces what an imported skill says with its source's document, read by the caller before
   * the lock is taken. The skill keeps its name, whatever the document calls itself now, and
   * its place in the library. Refused for a skill that was not imported.
   */
  async refreshImported(
    name: string,
    document: Pick<Skill, 'description' | 'instructions'> & { license?: string },
  ): Promise<LibrarySkill> {
    return this.change(async (tx) => {
      const { origin } = await this.held(tx, name);

      if (!origin) throw new GatewayError(409, `${name} was not imported; it has no source`);

      const at = new Date(this.clock());
      const { license: _before, ...from } = origin;

      await tx
        .update(skills)
        .set({
          description: document.description,
          instructions: document.instructions,
          origin: {
            ...from,
            ...(document.license ? { license: document.license } : {}),
            importedAt: at.toISOString(),
          },
          version: nextVersion,
          updatedAt: at,
        })
        .where(and(eq(skills.name, name), eq(skills.profileId, this.profileId)));

      return this.held(tx, name);
    });
  }
}
