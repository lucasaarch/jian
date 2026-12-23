import { readFile } from 'node:fs/promises';
import { OPT_IN_SKILLS, type Run } from '@jian/contracts';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { availableSkills } from '../src/skills/builtin/index.js';
import { Skills } from '../src/skills/service.js';
import { skillTools } from '../src/skills/tools.js';
import { profileRevisions } from '../src/storage/schema.js';
import { testServices } from './helpers/services.js';

const model = { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' } as const;
const token = 'test-token-that-is-at-least-32-characters';
const headers = { authorization: `Bearer ${token}` };

const skill = (name: string, instructions = 'Lead with the answer.') => ({
  name,
  description: `Use for ${name}`,
  instructions,
});

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('migrating a shared library back to individual agents', () => {
  const long = 'a'.repeat(64);
  const origin = (importedAt: string) => ({
    url: 'https://github.com/acme/tools/tree/main/skills/deploy',
    ref: 'main',
    importedAt,
  });

  /**
   * The gateway as it was before the library: a list of skills and of switched-off built-in
   * names on each agent, each given by `agents` from the newest edited to the oldest.
   */
  async function migrated(agents: Array<{ skills: unknown[]; disabled: string[] }>) {
    const services = await testServices();
    const db = services.store.db;
    const profiles = [];

    for (const [index] of agents.entries()) {
      profiles.push(
        await services.profiles.createProfile({
          name: `Agent ${index}`,
          instructions: 'Help.',
          model,
        }),
      );
    }

    await db.execute(sql`DROP TABLE skills CASCADE`);
    await db.execute(sql`DROP TABLE profile_skill_settings`);
    await db.execute(sql`ALTER TABLE memories DROP COLUMN shared_from`);
    await db.execute(sql`ALTER TABLE profiles ADD COLUMN skills jsonb NOT NULL DEFAULT '[]'`);
    await db.execute(
      sql`ALTER TABLE profiles ADD COLUMN disabled_skills jsonb NOT NULL DEFAULT '[]'`,
    );
    await db.execute(sql`UPDATE profile_revisions
      SET document = document || '{"skills": [], "disabledSkills": ["caveman"]}'::jsonb`);

    for (const [index, agent] of agents.entries()) {
      await db.execute(sql`UPDATE profiles SET
        updated_at = ${`2026-10-${String(25 - index).padStart(2, '0')}T10:00:00Z`},
        skills = ${JSON.stringify(agent.skills)}::jsonb,
        disabled_skills = ${JSON.stringify(agent.disabled)}::jsonb
        WHERE id = ${profiles[index]?.id}`);
    }

    const migration = await readFile(
      new URL('../migrations/0108_shared-skills.sql', import.meta.url),
      'utf8',
    );
    for (const statement of migration.split('--> statement-breakpoint')) {
      await db.execute(sql.raw(statement));
    }

    const individual = await readFile(
      new URL('../migrations/0127_agent-skills.sql', import.meta.url),
      'utf8',
    );
    for (const statement of individual.split('--> statement-breakpoint'))
      await db.execute(sql.raw(statement));
    await db.execute(sql`ALTER TABLE skills ADD COLUMN archived boolean NOT NULL DEFAULT false`);
    await db.execute(
      sql`ALTER TABLE skill_revisions ADD FOREIGN KEY(profile_id,name) REFERENCES skills ON DELETE CASCADE`,
    );
    await db.execute(
      sql`CREATE TRIGGER version_skill AFTER INSERT OR UPDATE OF version ON skills FOR EACH ROW EXECUTE FUNCTION record_skill_version()`,
    );
    await db.execute(
      sql`INSERT INTO skill_revisions SELECT profile_id,name,version,description,instructions,updated_at FROM skills`,
    );
    return { services, profiles: profiles.map((profile) => profile.id) };
  }

  const agents = () => [
    {
      skills: [
        { ...skill('checklist'), writtenBy: 'agent' },
        { ...skill('report', 'The newest way.'), writtenBy: 'agent' },
        { ...skill('deploy'), origin: origin('2026-10-02T10:00:00.000Z') },
        skill(long, 'The newest way.'),
      ],
      disabled: ['discernment-nudge', 'channel-replies', 'deploy'],
    },
    {
      skills: [
        { ...skill('checklist'), writtenBy: 'agent' },
        { ...skill('report', 'An older way.'), writtenBy: 'agent' },
        { ...skill('deploy'), origin: origin('2026-09-01T10:00:00.000Z') },
        skill('house-style'),
        skill(long, 'An older way.'),
      ],
      disabled: ['discernment-nudge', 'channel-replies', 'deploy', 'caveman'],
    },
    {
      skills: [{ ...skill('report', 'The oldest way.'), writtenBy: 'agent' }, skill('house-style')],
      disabled: ['channel-replies', 'deploy', 'discernment-nudge'],
    },
  ];

  it('keeps one of each skill, both of two that differ, and who wrote them', async () => {
    const { services, profiles } = await migrated(agents());
    const [newest, older, oldest] = profiles;
    const copies = await Promise.all(profiles.map((id) => services.skillLibrary(id).list()));
    for (const [index, items] of copies.entries()) {
      expect(items.map((item) => item.name)).toContain('deploy');
      expect(items.map((item) => item.name)).toContain('house-style');
      expect(
        items.every((item) => !item.authorProfileId || item.authorProfileId === profiles[index]),
      ).toBe(true);
    }
    const library = copies.flat();
    const held = Object.fromEntries(library.map((item) => [item.name, item]));

    expect(Object.keys(held).sort()).toEqual(
      [
        'checklist',
        'deploy',
        'house-style',
        'report',
        'report_2',
        'report_3',
        long,
        `${'a'.repeat(62)}_2`,
      ].sort(),
    );

    // The same skill on two agents is one, and the newest of them is its author.
    expect(held.checklist).toMatchObject({ writtenBy: 'agent', authorProfileId: newest });
    // Three that differ all stay: the newest agent's keeps the name.
    expect(held.report).toMatchObject({ instructions: 'The newest way.', authorProfileId: newest });
    expect(held.report_2).toMatchObject({ instructions: 'An older way.', authorProfileId: older });
    expect(held.report_3).toMatchObject({
      instructions: 'The oldest way.',
      authorProfileId: oldest,
    });
    // A renamed skill still fits what a name may be.
    expect(held[`${'a'.repeat(62)}_2`]?.instructions).toBe('An older way.');

    // Only an agent's own skill has an author: an import and the owner's writing have none.
    expect(held.deploy?.origin?.importedAt).toBe('2026-10-02T10:00:00.000Z');
    expect(held.deploy).not.toHaveProperty('authorProfileId');
    expect(held.deploy).not.toHaveProperty('writtenBy');
    expect(held['house-style']).not.toHaveProperty('authorProfileId');
    expect(held['house-style']).not.toHaveProperty('writtenBy');
    expect(held['house-style']).not.toHaveProperty('origin');
  });

  it('leaves off only what every agent had switched off', async () => {
    const { services, profiles } = await migrated(agents());
    const library = await services.skillLibrary(profiles[1] as string).read();

    // `caveman` was on for two agents; `deploy` is a library skill now, which was never off.
    expect(library.disabled).toEqual(['channel-replies', 'discernment-nudge']);
    expect(library.skills.every((item) => item.enabled)).toBe(true);
    expect(availableSkills(library, []).map((item) => item.name)).toEqual(
      expect.arrayContaining(['caveman', 'deploy', 'report_2']),
    );

    // The agents read as before, with nothing of the skills left on them or their history.
    for (const id of profiles) {
      const profile = await services.profiles.profile(id);

      expect(profile).not.toHaveProperty('skills');
      expect(profile).not.toHaveProperty('disabledSkills');
    }
    const revisions = await services.store.db
      .select({ document: profileRevisions.document })
      .from(profileRevisions);

    expect(revisions).toHaveLength(profiles.length);
    for (const { document } of revisions) {
      expect(document).not.toHaveProperty('skills');
      expect(document).not.toHaveProperty('disabledSkills');
      expect(document.name).toMatch(/^Agent \d$/);
    }
  });

  it('switches everything on when the agents shared nothing switched off', async () => {
    const { services, profiles } = await migrated([
      { skills: [], disabled: ['discernment-nudge'] },
      { skills: [], disabled: [] },
    ]);

    expect((await services.skillLibrary(profiles[0] as string).read()).disabled).toEqual([]);
  });

  it('starts an installation with no agent from the default', async () => {
    const { services } = await migrated([]);

    const profile = await services.profiles.createProfile({
      name: 'Atlas',
      instructions: 'Help.',
      model,
    });
    expect(await services.skillLibrary(profile.id).read()).toEqual({
      skills: [],
      disabled: [...OPT_IN_SKILLS],
    });
  });

  it('removes an agent’s library on deletion', async () => {
    const services = await testServices();
    const agent = await services.profiles.createProfile({
      name: 'Atlas',
      instructions: 'Help.',
      model,
    });
    await services.skillLibrary(agent.id).create(skill('report'), agent.id);

    await services.profiles.deleteProfile(agent.id);

    expect(await services.skillLibrary(agent.id).list()).toEqual([]);
  });
});

describe('the owner’s skill routes', () => {
  /** `files` is read on every request, so a test changes the repository by changing it. */
  async function setup(files: Record<string, string> = {}, network = { down: false }) {
    const services = await testServices();
    const fetcher = (async (input: RequestInfo | URL) => {
      if (network.down) throw new TypeError('fetch failed');

      const body = Object.entries(files).find(([path]) => String(input).endsWith(path))?.[1];

      return body === undefined
        ? new Response('Not Found', { status: 404 })
        : new Response(body, { status: 200 });
    }) as typeof globalThis.fetch;
    const app = createApp({
      ...services,
      skills: (id) => new Skills(services.skillLibrary(id), fetcher),
      token,
      logger: false,
    });

    apps.push(app);

    const agent = await services.profiles.createProfile({
      name: 'Atlas',
      instructions: 'Help.',
      model,
    });
    return { app, services, agent };
  }

  it('refuses every route to a caller without the owner’s token', async () => {
    const { app, services, agent } = await setup();
    await services.skillLibrary(agent.id).create(skill('house-style'));

    for (const [method, url, payload] of [
      ['GET', `/v1/profiles/${agent.id}/skills`],
      ['GET', `/v1/profiles/${agent.id}/built-in-skills`],
      ['POST', `/v1/profiles/${agent.id}/skills`, skill('other')],
      ['POST', `/v1/profiles/${agent.id}/skills/import`, { url: 'https://github.com/acme/tools' }],
      ['PATCH', `/v1/profiles/${agent.id}/skills/house-style`, { description: 'Changed' }],
      ['PUT', `/v1/profiles/${agent.id}/skills/house-style/enabled`, { enabled: false }],
      ['GET', `/v1/profiles/${agent.id}/skills/house-style/upstream`],
      ['POST', `/v1/profiles/${agent.id}/skills/house-style/update`],
      ['DELETE', `/v1/profiles/${agent.id}/skills/house-style`],
    ] as const) {
      const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });

      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }

    expect(await services.skillLibrary(agent.id).list()).toMatchObject([
      { name: 'house-style', description: 'Use for house-style', enabled: true },
    ]);
  });

  it('writes, edits, lists and removes a skill of the owner', async () => {
    const { app, services, agent } = await setup();

    await services.skillLibrary(agent.id).create(skill('report'), agent.id);

    const created = await app.inject({
      method: 'POST',
      url: `/v1/profiles/${agent.id}/skills`,
      headers,
      payload: skill('house-style'),
    });

    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: 'house-style', enabled: true, version: 1 });
    expect(created.json()).not.toHaveProperty('writtenBy');
    expect(created.json()).not.toHaveProperty('authorProfileId');

    // A name is one skill, and a built-in's name is the gateway's.
    for (const name of ['house-style', 'memory-keeping']) {
      const again = await app.inject({
        method: 'POST',
        url: `/v1/profiles/${agent.id}/skills`,
        headers,
        payload: skill(name),
      });

      expect(again.statusCode, name).toBe(409);
    }
    // The author is not the caller's to say.
    const forged = await app.inject({
      method: 'POST',
      url: `/v1/profiles/${agent.id}/skills`,
      headers,
      payload: { ...skill('forged'), writtenBy: 'agent', authorProfileId: agent.id },
    });
    expect(forged.statusCode).toBe(400);

    // The owner edits any of them, an agent's included, and it stays that agent's.
    const edited = await app.inject({
      method: 'PATCH',
      url: `/v1/profiles/${agent.id}/skills/report`,
      headers,
      payload: { instructions: 'Numbers first.' },
    });

    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({
      name: 'report',
      description: 'Use for report',
      instructions: 'Numbers first.',
      writtenBy: 'agent',
      authorProfileId: agent.id,
      // Every edit is a version of the skill.
      version: 2,
    });

    const listed = await app.inject({
      method: 'GET',
      url: `/v1/profiles/${agent.id}/skills`,
      headers,
    });

    expect((listed.json() as Array<{ name: string }>).map((item) => item.name)).toEqual([
      'report',
      'house-style',
    ]);

    for (const [method, url, payload] of [
      ['PATCH', `/v1/profiles/${agent.id}/skills/missing`, { description: 'Changed' }],
      ['PATCH', `/v1/profiles/${agent.id}/skills/memory-keeping`, { description: 'Changed' }],
      ['DELETE', `/v1/profiles/${agent.id}/skills/memory-keeping`, undefined],
    ] as const) {
      const response = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

      expect(response.statusCode, `${method} ${url}`).toBe(404);
    }

    const removed = await app.inject({
      method: 'DELETE',
      url: `/v1/profiles/${agent.id}/skills/report`,
      headers,
    });

    expect(removed.statusCode).toBe(204);
    expect((await services.skillLibrary(agent.id).list()).map((item) => item.name)).toEqual([
      'house-style',
    ]);
  });

  it('accepts skills beyond the former library limit', async () => {
    const { app, services, agent } = await setup();

    for (let index = 0; index < 60; index++) {
      await services.skillLibrary(agent.id).create(skill(`held-${index}`));
    }

    const response = await app.inject({
      method: 'POST',
      url: `/v1/profiles/${agent.id}/skills`,
      headers,
      payload: skill('one-more'),
    });

    expect(response.statusCode).toBe(201);
    expect(await services.skillLibrary(agent.id).list()).toHaveLength(61);
  });

  it('switches a built-in or a library skill off and on for this agent', async () => {
    const { app, services, agent } = await setup();
    await services.skillLibrary(agent.id).create(skill('house-style'));
    const set = (name: string, enabled: boolean) =>
      app.inject({
        method: 'PUT',
        url: `/v1/profiles/${agent.id}/skills/${name}/enabled`,
        headers,
        payload: { enabled },
      });
    const builtin = async (name: string) =>
      (
        (
          await app.inject({
            method: 'GET',
            url: `/v1/profiles/${agent.id}/built-in-skills`,
            headers,
          })
        ).json() as Array<{
          name: string;
          enabled: boolean;
          instructions: string;
        }>
      ).find((item) => item.name === name);
    const offered = async () =>
      availableSkills(await services.skillLibrary(agent.id).read(), []).map((item) => item.name);

    expect((await builtin('channel-replies'))?.enabled).toBe(true);
    expect((await builtin('discernment-nudge'))?.enabled).toBe(false);

    const off = await set('channel-replies', false);

    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({ name: 'channel-replies', enabled: false });
    expect(await builtin('channel-replies')).toMatchObject({ enabled: false });
    expect((await builtin('channel-replies'))?.instructions).not.toBe('');
    expect((await set('house-style', false)).statusCode).toBe(200);
    expect(await offered()).not.toContain('channel-replies');
    expect(await offered()).not.toContain('house-style');

    const listed = await app.inject({
      method: 'GET',
      url: `/v1/profiles/${agent.id}/skills`,
      headers,
    });

    expect(listed.json()).toMatchObject([{ name: 'house-style', enabled: false }]);

    expect((await set('channel-replies', true)).json()).toEqual({
      name: 'channel-replies',
      enabled: true,
    });
    expect((await set('discernment-nudge', true)).statusCode).toBe(200);
    expect(await offered()).toEqual(
      expect.arrayContaining(['channel-replies', 'discernment-nudge']),
    );
    expect((await set('missing', false)).statusCode).toBe(404);

    // Removed, a switched-off skill leaves the list: a new one of that name starts on.
    await app.inject({
      method: 'DELETE',
      url: `/v1/profiles/${agent.id}/skills/house-style`,
      headers,
    });
    expect((await services.skillLibrary(agent.id).read()).disabled).not.toContain('house-style');
  });

  it('imports from GitHub into the library and answers what it imported', async () => {
    const { app, services, agent } = await setup({
      'skills/deploy/SKILL.md':
        '---\nname: deploy\ndescription: Ship a release safely\n---\n\nRun the pipeline.\n',
    });
    await services.skillLibrary(agent.id).create(skill('house-style'));

    const response = await app.inject({
      method: 'POST',
      url: `/v1/profiles/${agent.id}/skills/import`,
      headers,
      payload: { url: 'https://github.com/acme/tools/tree/main/skills/deploy' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject([
      {
        name: 'deploy',
        instructions: 'Run the pipeline.',
        enabled: true,
        origin: { ref: 'main' },
      },
    ]);
    expect((await services.skillLibrary(agent.id).list()).map((item) => item.name).sort()).toEqual([
      'deploy',
      'house-style',
    ]);
  });

  const document = (description: string, body: string, name = 'deploy') =>
    `---\nname: ${name}\ndescription: ${description}\nlicense: MIT\n---\n\n${body}\n`;
  const address = 'https://github.com/acme/tools/tree/main/skills/deploy';

  it('says when an imported skill’s source changed, and copies it again when asked', async () => {
    const files = { 'skills/deploy/SKILL.md': document('Ship a release', 'Run the pipeline.') };
    const { app, services, agent } = await setup(files);
    await services.skillLibrary(agent.id).create(skill('house-style'));
    const send = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
      app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

    const [imported] = (
      await send('POST', `/v1/profiles/${agent.id}/skills/import`, { url: address })
    ).json();

    // Last changed when it was imported, to the millisecond: a later edit shows as one.
    expect(imported).toMatchObject({ version: 1, origin: { url: address, license: 'MIT' } });
    expect(imported.updatedAt).toBe(imported.origin.importedAt);

    // Only an imported skill has a source to ask.
    for (const [method, url, status] of [
      ['GET', `/v1/profiles/${agent.id}/skills/house-style/upstream`, 409],
      ['POST', `/v1/profiles/${agent.id}/skills/house-style/update`, 409],
      ['GET', `/v1/profiles/${agent.id}/skills/missing/upstream`, 404],
      ['POST', `/v1/profiles/${agent.id}/skills/memory-keeping/update`, 404],
    ] as const) {
      expect((await send(method, url)).statusCode, `${method} ${url}`).toBe(status);
    }

    const same = await send('GET', `/v1/profiles/${agent.id}/skills/deploy/upstream`);

    expect(same.statusCode).toBe(200);
    expect(same.json()).toMatchObject({ changed: false });

    // The repository moves on, and renames the skill while it is at it.
    files['skills/deploy/SKILL.md'] = document('Ship it', 'Run the new pipeline.', 'shipping');

    expect(
      (await send('GET', `/v1/profiles/${agent.id}/skills/deploy/upstream`)).json(),
    ).toMatchObject({
      changed: true,
    });
    // Asking changes nothing.
    expect(
      (await services.skillLibrary(agent.id).list()).find((item) => item.name === 'deploy'),
    ).toEqual(imported);

    const updated = await send('POST', `/v1/profiles/${agent.id}/skills/deploy/update`);

    expect(updated.statusCode).toBe(200);
    // It keeps the name the library knows it by, and where it came from.
    expect(updated.json()).toMatchObject({
      name: 'deploy',
      description: 'Ship it',
      instructions: 'Run the new pipeline.',
      version: 2,
      createdAt: imported.createdAt,
      origin: { url: address, ref: 'main', license: 'MIT' },
    });
    expect(updated.json().updatedAt).toBe(updated.json().origin.importedAt);
    expect(Date.parse(updated.json().updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(imported.updatedAt),
    );
    expect((await services.skillLibrary(agent.id).list()).map((item) => item.name).sort()).toEqual([
      'deploy',
      'house-style',
    ]);
    expect(
      (await send('GET', `/v1/profiles/${agent.id}/skills/deploy/upstream`)).json(),
    ).toMatchObject({
      changed: false,
    });

    // Edited here, it differs from its source again; importing it once more is a version too.
    await send('PATCH', `/v1/profiles/${agent.id}/skills/deploy`, { instructions: 'Ask first.' });
    expect(
      (await send('GET', `/v1/profiles/${agent.id}/skills/deploy/upstream`)).json(),
    ).toMatchObject({
      changed: true,
    });
    files['skills/deploy/SKILL.md'] = document('Ship it', 'Run the new pipeline.');
    const [again] = (
      await send('POST', `/v1/profiles/${agent.id}/skills/import`, { url: address })
    ).json();
    expect(again).toMatchObject({
      name: 'deploy',
      version: 4,
      instructions: 'Run the new pipeline.',
    });
  });

  it('updates one skill of an imported folder from its own document', async () => {
    const files = {
      'contents/skills?ref=main': JSON.stringify([
        { name: 'deploy', type: 'dir' },
        { name: 'review', type: 'dir' },
      ]),
      'skills/deploy/SKILL.md': document('Ship a release', 'Run the pipeline.'),
      'skills/review/SKILL.md': document('Review a change', 'Read the diff.', 'review'),
    };
    const { app, services, agent } = await setup(files);

    await app.inject({
      method: 'POST',
      url: `/v1/profiles/${agent.id}/skills/import`,
      headers,
      payload: { url: 'https://github.com/acme/tools/tree/main/skills' },
    });
    files['skills/review/SKILL.md'] = document('Review a change', 'Read the tests.', 'review');

    const updated = await app.inject({
      method: 'POST',
      url: `/v1/profiles/${agent.id}/skills/review/update`,
      headers,
    });

    expect(updated.statusCode).toBe(200);
    expect(await services.skillLibrary(agent.id).list()).toMatchObject([
      { name: 'deploy', instructions: 'Run the pipeline.', version: 1 },
      { name: 'review', instructions: 'Read the tests.', version: 2 },
    ]);
  });

  it('leaves the skill as it was when its source cannot be read', async () => {
    const files: Record<string, string> = {
      'skills/deploy/SKILL.md': document('Ship a release', 'Run the pipeline.'),
    };
    const network = { down: false };
    const { app, services, agent } = await setup(files, network);
    const ask = async () => [
      (
        await app.inject({
          method: 'GET',
          url: `/v1/profiles/${agent.id}/skills/deploy/upstream`,
          headers,
        })
      ).statusCode,
      (
        await app.inject({
          method: 'POST',
          url: `/v1/profiles/${agent.id}/skills/deploy/update`,
          headers,
        })
      ).statusCode,
    ];

    await app.inject({
      method: 'POST',
      url: `/v1/profiles/${agent.id}/skills/import`,
      headers,
      payload: { url: address },
    });
    const before = await services.skillLibrary(agent.id).list();
    files['skills/deploy/SKILL.md'] = document('Ship it', 'Run the new pipeline.');

    // GitHub out of reach, then the document gone from the repository.
    network.down = true;
    expect(await ask()).toEqual([502, 502]);
    network.down = false;
    delete files['skills/deploy/SKILL.md'];
    expect(await ask()).toEqual([502, 502]);

    expect(await services.skillLibrary(agent.id).list()).toEqual(before);
  });
});

describe('the skills an agent writes', () => {
  type Tool = { execute: (input: Record<string, unknown>) => Promise<Record<string, unknown>> };

  async function setup() {
    const services = await testServices();
    const create = (name: string) =>
      services.profiles.createProfile({ name, instructions: 'Help.', model });
    const [atlas, nova] = [await create('Atlas'), await create('Nova')];
    const tools = (profileId: string) =>
      skillTools(services.skillLibrary(profileId), { profileId } as Run) as unknown as Record<
        'create_skill' | 'update_skill' | 'delete_skill',
        Tool
      >;

    return {
      services,
      atlas: tools(atlas.id),
      nova: tools(nova.id),
      ids: [atlas.id, nova.id] as const,
    };
  }

  it('isolates what one agent writes and records its author', async () => {
    const { services, atlas, ids } = await setup();

    const result = await atlas.create_skill.execute(skill('report'));

    expect(result).toEqual({
      created: 'report',
      yours: [{ name: 'report', description: 'Use for report' }],
    });
    expect(await services.skillLibrary(ids[0]).list()).toMatchObject([
      { name: 'report', writtenBy: 'agent', authorProfileId: ids[0], enabled: true },
    ]);
    expect(await services.skillLibrary(ids[1]).list()).toEqual([]);
    expect(
      availableSkills(await services.skillLibrary(ids[0]).read(), []).map((item) => item.name),
    ).toContain('report');

    await atlas.update_skill.execute({ name: 'report', instructions: 'Numbers first.' });
    expect((await services.skillLibrary(ids[0]).list())[0]?.instructions).toBe('Numbers first.');

    await atlas.delete_skill.execute({ name: 'report' });
    expect(await services.skillLibrary(ids[0]).list()).toEqual([]);
  });

  it('changes only its own: not another agent’s, the owner’s or an imported one', async () => {
    const { services, atlas, nova, ids } = await setup();
    await atlas.create_skill.execute(skill('report'));
    await services.skillLibrary(ids[1]).create(skill('house-style'));
    await services.skillLibrary(ids[1]).addImported([
      {
        ...skill('deploy'),
        origin: { url: 'https://github.com/acme/tools', importedAt: '2026-10-02T10:00:00.000Z' },
      },
    ]);
    await expect(nova.delete_skill.execute({ name: 'report' })).rejects.toMatchObject({
      statusCode: 404,
    });
    const before = await services.skillLibrary(ids[1]).list();

    for (const [name, whose] of [
      ['house-style', 'written by the owner'],
      ['deploy', 'imported by the owner'],
    ] as const) {
      for (const attempt of [
        () => nova.update_skill.execute({ name, instructions: 'Mine now.' }),
        () => nova.delete_skill.execute({ name }),
      ]) {
        await expect(attempt(), name).rejects.toMatchObject({
          statusCode: 403,
          message: expect.stringContaining(whose),
        });
      }
    }

    expect(await services.skillLibrary(ids[1]).list()).toEqual(before);
    // Nor does it show as one of the caller's.
    expect((await nova.create_skill.execute(skill('notes'))).yours).toEqual([
      { name: 'notes', description: 'Use for notes' },
    ]);
  });

  it('protects reserved names as the library grows', async () => {
    const { services, atlas, nova, ids } = await setup();
    await atlas.create_skill.execute(skill('report'));

    await nova.create_skill.execute(skill('report'));
    await expect(nova.create_skill.execute(skill('report'))).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(nova.create_skill.execute(skill('memory-keeping'))).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(
      nova.update_skill.execute({ name: 'missing', description: 'Changed' }),
    ).rejects.toMatchObject({ statusCode: 404 });

    for (let index = 1; index < 60; index++) {
      await services.skillLibrary(ids[1]).create(skill(`held-${index}`));
    }

    await nova.create_skill.execute(skill('one-more'));
    expect(await services.skillLibrary(ids[1]).list()).toHaveLength(61);
  });
});
