import { graphSchema, recallSchema } from '@jian/contracts';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { testServices } from './helpers/services.js';
import { turnOf } from './helpers/turn.js';

async function setup() {
  let time = Date.parse('2025-04-20T09:00:00Z');
  const services = await testServices(() => time);
  const input = {
    instructions: 'Help.',
    model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  };
  const { id } = await services.profiles.createProfile({ ...input, name: 'Harbor' });
  const other = await services.profiles.createProfile({ ...input, name: 'Birch' });
  const run = async (text: string) => {
    const session = await services.sessions.createSession(id, { channel: 'api' });
    return services.runs.submit(id, session.id, { text, requestKey: session.id });
  };
  return {
    id,
    other: other.id,
    run,
    services,
    mem: services.memories,
    advance: () => {
      time += 86400000;
    },
  };
}

describe('knowledge graph', () => {
  it('joins separate conversations through aliases, traces the selected path and forgets its origin', async () => {
    const { mem, id, run, services } = await setup();
    const first = await run('The library closes early on Fridays.');
    const second = await run('The navigation team depends on the library.');
    await mem.remember(
      id,
      { key: 'hours', content: first.input, expectedVersion: 0 },
      first.sessionId,
      first.id,
    );
    await mem.remember(
      id,
      {
        key: 'library',
        content: 'The local archive',
        expectedVersion: 0,
        connections: [{ target: 'hours', relation: 'about' }],
      },
      second.sessionId,
      second.id,
    );
    await mem.remember(
      id,
      {
        key: 'sailing',
        content: 'The navigation team',
        kind: 'project',
        aliases: ['Seabird'],
        expectedVersion: 0,
        connections: [{ target: 'library', relation: 'depends_on' }],
      },
      second.sessionId,
      second.id,
    );
    const question = await run('Seabird');
    const turn = turnOf(await services.contexts.context(question, []));
    expect(turn).toContain(first.input);
    await services.sessions.record(
      id,
      question.sessionId,
      question.id,
      'assistant',
      'Check the opening hours.',
    );
    expect(
      (await services.sessions.messages(id, question.sessionId)).find((m) => m.role === 'assistant')
        ?.hasMemories,
    ).toBe(true);
    const traces = recallSchema.array().parse(await mem.recalls(id, { runId: question.id }));
    expect(traces.find((t) => t.key === 'hours')?.sources).toEqual([first.sessionId]);
    expect(traces.find((t) => t.key === 'hours')?.path.map((e) => e.relation)).toEqual([
      'depends_on',
      'about',
    ]);
    expect((await mem.evidence(id, 'hours'))[0]?.runId).toBe(first.id);
    const map = graphSchema.parse(await mem.browse(id, { focus: 'sailing', depth: '2' }));
    expect(map.edges).toHaveLength(2);
    expect((await mem.browse(id, { q: 'seabird' })).nodes.map((n) => n.key)).toEqual(['sailing']);
    await mem.edit(id, 'hours', { content: 'Open daily.', expectedVersion: 1 });
    expect((await mem.recalls(id, { key: 'hours' }))[0]?.content).toEqual(first.input);
    await mem.forget(id, 'library');
    expect((await mem.recalls(id, { runId: question.id })).map((r) => r.key)).toEqual(['sailing']);
  });
  it('finds older project knowledge before recent incidental matches and leaves loose inferred links out', async () => {
    const { mem, id, run, services, advance } = await setup();
    await mem.remember(id, {
      key: 'harbor-electron',
      title: 'Harbor Electron startup',
      content: 'Keep Harbor preload modules outside the React renderer.',
      expectedVersion: 0,
    });
    await mem.remember(id, {
      key: 'orchard-planning',
      content: 'Orchard invoices go to the finance team.',
      expectedVersion: 0,
    });
    await mem.link(id, 'harbor-electron', 'orchard-planning');
    await services.store.db.execute(sql`
      update memory_edges set origin='inferred' where profile_id=${id}
    `);
    advance();
    await services.store.db.execute(sql`
      insert into memories (profile_id, key, title, content, version, updated_at)
      select ${id}, 'orchard-note-' || n, 'Orchard planning ' || n,
        'The Orchard portal uses React for invoice screen ' || n, 1, now()
      from generate_series(1, 105) n
    `);

    const question = await run('Preciso ajustar Harbor Electron e React');
    const context = turnOf(await services.contexts.context(question, []));
    expect(context).toContain('Keep Harbor preload modules');
    expect(context).not.toContain('Orchard');
    expect((await mem.recalls(id, { runId: question.id })).map(({ key }) => key)).toEqual([
      'harbor-electron',
    ]);
    expect((await mem.readForRun(question, 'Harbor Electron React')).map(({ key }) => key)).toEqual(
      ['harbor-electron'],
    );
    expect(await mem.readForRun(question, 'Orchard invoices')).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'orchard-planning' })]),
    );
  });

  it('keeps the old view, excludes unresolved facts and accepts explicit corrections', async () => {
    const { id, mem, advance, services, run } = await setup();
    await mem.remember(id, { key: 'coffee', content: 'Coffee with milk', expectedVersion: 0 });
    advance();
    await mem.remember(id, {
      key: 'coffee',
      content: 'Coffee without milk',
      change: 'uncertain',
      expectedVersion: 1,
    });
    expect(turnOf(await services.contexts.context(await run('Coffee'), []))).not.toContain(
      'Coffee with milk',
    );
    const [conflict] = await mem.conflicts(id, {});
    await mem.resolve(id, conflict?.id ?? '', { choice: 'accept', expectedVersion: 1 });
    expect((await mem.get(id, 'coffee')).content).toBe('Coffee without milk');
    const past = graphSchema.parse(await mem.browse(id, { at: '2025-04-20T12:00:00.000Z' }));
    expect(past.nodes[0]?.content).toBe('Coffee with milk');
    const question = await run('Which coffee did I prefer before?');
    const old = await mem.readForRun(question, 'coffee', '2025-04-20T12:00:00.000Z');
    expect(old.map((n) => n.content)).toEqual(['Coffee with milk']);
    expect((await mem.recalls(id, { runId: question.id }))[0]?.version).toBe(1);
    expect((await mem.history(id, 'coffee')).map((r) => r.version)).toEqual([2, 1]);
    expect((await mem.browse(id, {}, true)).nodes).toHaveLength(2);
  });
  it('rejects cross-agent edges atomically, deduplicates concurrent writes, merges and resets', async () => {
    const { mem, id, other, services } = await setup();
    await mem.remember(other, { key: 'secret', content: 'Unavailable', expectedVersion: 0 });
    await expect(
      mem.remember(id, {
        key: 'attempt',
        content: 'Local',
        expectedVersion: 0,
        connections: [{ target: 'secret', relation: 'uses' }],
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await mem.memories(id)).toEqual([]);
    await Promise.all(
      ['north', 'south'].map((key) =>
        mem.remember(id, { key, content: 'Same fact', expectedVersion: 0 }),
      ),
    );
    const [node] = await mem.memories(id);
    expect(await mem.memories(id)).toHaveLength(1);
    const target = node?.key ?? '';
    await mem.remember(id, { key: 'another', content: 'Different phrasing', expectedVersion: 0 });
    await mem.remember(id, {
      key: 'topic',
      content: 'Topic',
      expectedVersion: 0,
      connections: [{ target: 'another', relation: 'about' }],
    });
    await mem.merge(id, {
      target,
      source: 'another',
      sourceVersion: 1,
      targetVersion: 1,
      content: 'Consolidated',
    });
    expect((await mem.get(id, target)).links).toEqual(['topic']);
    await services.profiles.resetProfile(id);
    expect((await mem.browse(id, {})).nodes).toEqual([]);
    expect((await mem.browse(other, {})).nodes).toHaveLength(1);
  });

  it('retains independent facts while erasing exclusive derivatives and pending reviews', async () => {
    const { id, mem, run, services, advance } = await setup();
    const request = await run('Remember the project deadline.');
    await mem.remember(
      id,
      { key: 'deadline', content: 'Launch on Friday', expectedVersion: 0 },
      request.sessionId,
      request.id,
    );
    await mem.remember(id, {
      key: 'reminder',
      content: 'Prepare the day before',
      expectedVersion: 0,
      connections: [{ target: 'deadline', relation: 'derived_from' }],
    });
    const review = await services.learning.schedule(id);
    expect(review?.input).toContain('memory:deadline');
    if (!review) throw new Error('Missing review');
    advance();
    await mem.forget(id, 'deadline');
    expect(await mem.memories(id)).toEqual([]);
    await expect(
      mem.remember(
        id,
        {
          key: 'reminder',
          sourceRunId: request.id,
          content: 'Prepare the day before',
          expectedVersion: 0,
        },
        review.sessionId,
        review.id,
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
  it('only retrieves the current successor and restores a removed connection', async () => {
    const { id, mem, services, run } = await setup();
    await mem.remember(id, {
      key: 'previous',
      content: 'Saffron lives in Bristol',
      expectedVersion: 0,
    });
    await mem.remember(id, {
      key: 'current',
      content: 'Saffron lives in Exeter',
      expectedVersion: 0,
      connections: [{ target: 'previous', relation: 'supersedes' }],
    });
    const question = await run('Where does Saffron live?');
    const context = turnOf(await services.contexts.context(question, []));
    expect(context).toContain('Exeter');
    expect(context).not.toContain('Bristol');
    const [edge] = (await mem.browse(id, {})).edges;
    await mem.removeEdge(id, edge?.id ?? '');
    expect((await mem.get(id, 'previous')).validUntil).toBeUndefined();
  });
});

it('maps every memory and outgoing connection across cursors without including other agents or bodies', async () => {
  const { mem, id, other } = await setup();
  for (const agent of [id, other]) {
    await mem.remember(agent, { key: 'atlas', content: 'Field notes', expectedVersion: 0 });
    await mem.remember(agent, {
      key: 'harbor',
      content: 'Harbor location',
      expectedVersion: 0,
      connections: [{ target: 'atlas', relation: 'about' }],
    });
  }
  await mem.remember(other, { key: 'private', content: 'Private location', expectedVersion: 0 });
  const page = await mem.map(id, { after: 'atlas' });
  expect(page.nodes.map((n) => n.key)).toEqual(['harbor']);
  expect(page.nodes[0]).not.toHaveProperty('content');
  expect(page.edges).toEqual([{ source: 'harbor', target: 'atlas', relation: 'about' }]);
  expect((await mem.map(id, { q: 'location' })).nodes.map((n) => n.key)).toEqual(['harbor']);
  await mem.forget(id, 'atlas');
  expect((await mem.map(id, {})).edges).toEqual([]);
});

it('keeps cross-page edges when a map exceeds a batch', async () => {
  const { services, mem, id } = await setup();
  await services.store.db.execute(sql`
    insert into memories(profile_id,key,content,version)
    select ${id},'entry-'||lpad(i::text,4,'0'),'Sample',1 from generate_series(1,1501) i`);
  await services.store.db.execute(sql`insert into memory_edges(profile_id,a_key,b_key)
    values (${id},'entry-0001','entry-1501')`);
  const first = await mem.map(id, {});
  expect(first.next).toBeTruthy();
  const last = await mem.map(id, { after: first.next });
  expect(last.next).toBeUndefined();
  expect(new Set([...first.nodes, ...last.nodes].map((n) => n.key)).size).toBe(1501);
  expect([...first.edges, ...last.edges]).toEqual([
    { source: 'entry-0001', target: 'entry-1501', relation: 'related_to' },
  ]);
});
