import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { workspaceTool } from '../src/workspaces/tool.js';
import { projectRow } from './helpers/rows.js';
import { testServices } from './helpers/services.js';
import { turnOf } from './helpers/turn.js';

const token = 'test-token-that-is-at-least-32-characters';
const headers = { authorization: `Bearer ${token}` };
const apps: Array<{ close: () => Promise<unknown> }> = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function setup() {
  const services = await testServices();
  const app = createApp({ ...services, token, logger: false });
  const input = {
    model: { provider: 'openai' as const, modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  };
  const profile = await services.profiles.createProfile({ ...input, name: 'Owner' });
  const other = await services.profiles.createProfile({ ...input, name: 'Other' });
  const note = (key: string, content: string) =>
    services.memories.remember(profile.id, { key, content, expectedVersion: 0 });

  apps.push(app);

  return { services, app, profile, other, note };
}

describe('memories pinned to projects', () => {
  it('pins by route, reads the pins back, and keeps profiles apart', async () => {
    const f = await setup();
    const mine = await projectRow(
      f.services.store,
      f.profile.id,
      'git@github.com:example/jian.git',
    );
    const theirs = await projectRow(
      f.services.store,
      f.other.id,
      'git@github.com:example/other.git',
    );

    await f.note('deploys', 'Deploys go out on Tuesdays.');
    const url = `/v1/profiles/${f.profile.id}/memories/deploys/projects`;

    expect(
      (await f.app.inject({ method: 'PUT', url, payload: { projectIds: [] } })).statusCode,
    ).toBe(401);

    const pinned = await f.app.inject({
      method: 'PUT',
      url,
      headers,
      payload: { projectIds: [mine.id, mine.id] },
    });

    expect(pinned.statusCode).toBe(200);
    expect(pinned.json().projectIds).toEqual([mine.id]);

    const list = await f.app.inject({ url: `/v1/profiles/${f.profile.id}/memories`, headers });

    expect(list.json()[0].projectIds).toEqual([mine.id]);

    // Another profile's project is not found, and the pins stay as they were.
    const stranger = await f.app.inject({
      method: 'PUT',
      url,
      headers,
      payload: { projectIds: [theirs.id] },
    });

    expect(stranger.statusCode).toBe(404);
    expect((await f.services.memories.memories(f.profile.id))[0]?.projectIds).toEqual([mine.id]);

    // Another profile cannot reach this one's memory.
    await expect(
      f.services.memories.setProjects(f.other.id, 'deploys', { projectIds: [theirs.id] }),
    ).rejects.toMatchObject({ statusCode: 404 });

    const cleared = await f.app.inject({
      method: 'PUT',
      url,
      headers,
      payload: { projectIds: [] },
    });

    expect(cleared.json().projectIds).toEqual([]);
  });

  it('recalls the repository in the current request independently of legacy selections', async () => {
    const f = await setup();
    const project = await projectRow(
      f.services.store,
      f.profile.id,
      'git@github.com:example/jian.git',
    );
    const elsewhere = await projectRow(
      f.services.store,
      f.profile.id,
      'git@github.com:example/site.git',
    );

    await f.note('release-rules', 'Tag releases from main only.');
    await f.note('garden', 'Tomatoes need staking in June.');
    await f.note('site-release', 'Tag releases from the Site staging branch only.');
    await f.services.memories.setProjects(f.profile.id, 'site-release', {
      projectIds: [elsewhere.id],
    });
    await f.services.memories.link(f.profile.id, 'release-rules', 'site-release');
    await f.services.memories.setProjects(f.profile.id, 'release-rules', {
      projectIds: [project.id],
    });

    const recall = async (
      projectId: string | undefined,
      requestKey: string,
      text = 'Hello there, anything to know?',
    ) => {
      const session = projectId
        ? await f.services.sessions.createGatewaySession(f.profile.id, { projectId })
        : await f.services.sessions.createSession(f.profile.id, { channel: 'api' });
      const run = await f.services.runs.submit(f.profile.id, session.id, {
        text,
        requestKey,
      });

      return turnOf(await f.services.contexts.context(run, []));
    };

    const context = await recall(elsewhere.id, 'a', 'How do we tag releases in example/jian?');
    expect(context).toContain('Tag releases from main only.');
    expect(context).not.toContain('Site staging branch');
    expect(await recall(project.id, 'b', 'How do we tag releases?')).not.toContain(
      'Tag releases from main only.',
    );
    expect(await recall(undefined, 'c')).not.toContain('Tag releases');
  });

  it('changes project preferences within one conversation and refuses ambiguous short names', async () => {
    const { services, profile, other } = await setup();
    for (const owner of ['north', 'south']) {
      const project = await projectRow(
        services.store,
        profile.id,
        `git@github.com:${owner}/atlas.git`,
      );
      await services.memories.remember(profile.id, {
        key: owner,
        kind: 'preference',
        content: `Use ${owner} conventions.`,
        expectedVersion: 0,
      });
      await services.memories.setProjects(profile.id, owner, { projectIds: [project.id] });
    }
    const session = await services.sessions.createGatewaySession(profile.id, {});
    const run = await services.runs.submit(profile.id, session.id, {
      text: 'Inspect north/atlas',
      requestKey: 'first',
    });
    const first = await services.contexts.context(run, []);
    expect(first.system).toContain('Use north conventions.');
    expect(first.system).not.toContain('Use south conventions.');
    const second = await services.contexts.context({ ...run, input: 'Inspect south/atlas' }, []);
    expect(second.system).toContain('Use south conventions.');
    expect(second.system).not.toContain('Use north conventions.');
    const notes = async (repository: string, id = profile.id) =>
      workspaceTool(services.store.db, id).execute?.(
        { repository },
        { toolCallId: 'lookup', messages: [], context: {} },
      );
    expect(await notes('atlas')).not.toHaveProperty('projectPreferences');
    expect(await notes('https://github.com/north/atlas.git')).toMatchObject({
      projectPreferences: [{ key: 'north' }],
    });
    expect(await notes('north/atlas', other.id)).not.toHaveProperty('projectPreferences');
  });

  it('drops a pin along with its memory', async () => {
    const f = await setup();
    const project = await projectRow(
      f.services.store,
      f.profile.id,
      'git@github.com:example/jian.git',
    );

    await f.note('a-key', 'First.');
    await f.services.memories.setProjects(f.profile.id, 'a-key', { projectIds: [project.id] });
    await f.services.memories.forget(f.profile.id, 'a-key');
    await f.note('a-key', 'Again.');

    expect((await f.services.memories.memories(f.profile.id))[0]?.projectIds).toEqual([]);
  });
});
