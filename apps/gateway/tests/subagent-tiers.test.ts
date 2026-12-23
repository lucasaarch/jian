import type { ProviderModelList, ProviderRecord } from '@jian/contracts';
import { describe, expect, it } from 'vitest';
import type { Judge } from '../src/decisions/service.js';
import { ModelCatalog } from '../src/providers/catalog-source.js';
import { modelTier, TierModels } from '../src/providers/tiers.js';
import { chooseTier } from '../src/tasks/tier.js';
import { testServices } from './helpers/services.js';

const now = 1_700_000_000_000;
const chat = (release: string, effort = false, output?: number, input = (output ?? 0) / 5) => ({
  modalities: { input: ['text'], output: ['text'] },
  limit: { context: 200_000, output: 32_000 },
  release_date: release,
  ...(effort ? { reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }] } : {}),
  ...(output !== undefined ? { cost: { input, output } } : {}),
});

/** Metadata for the five models currently selected in the gateway catalog. */
const catalog = new ModelCatalog(
  (async () =>
    Response.json({
      openai: {
        models: {
          'gpt-6.3-astra': chat('2026-12-11', true, 40),
          'gpt-6.2-sol': chat('2026-11-17', true, 10),
          'gpt-6.1-terra': chat('2026-10-26', true, 5),
          'gpt-6-luna': chat('2026-09-22', true, 0.5),
        },
      },
      xai: { models: { 'grok-4.7': chat('2026-09-21', true, 6, 2) } },
    })) as typeof globalThis.fetch,
  () => now,
  'https://models.test/api.json',
);

const provider = (
  id: string,
  kind: ProviderRecord['kind'],
  extra: Partial<ProviderRecord> = {},
): ProviderRecord => ({
  id,
  name: id,
  kind,
  createdAt: new Date(now).toISOString(),
  ...extra,
});

const listed: Record<string, string[]> = {
  'openai-key': ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
  chatgpt: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
  grok: ['grok-4.7'],
};

function tiers(records: ProviderRecord[]) {
  return new TierModels(
    { providers: async () => records },
    {
      list: async (providerId: string): Promise<ProviderModelList> => ({
        providerId,
        models: (listed[providerId] ?? []).map((id) => ({
          id,
          contextWindow: 200_000,
          maxOutputTokens: 32_000,
          reasoningEfforts: [],
          inputModalities: ['text'],
          outputModalities: ['text'],
          known: true,
        })),
        fetchedAt: new Date(now).toISOString(),
        stale: false,
      }),
    },
    catalog,
  );
}

describe('the tier a model is in', () => {
  it('reads it from the family name', () => {
    const tier = (id: string) => modelTier({ id });

    expect(
      ['claude-haiku-5-5', 'gpt-5.4-mini', 'gpt-5-nano', 'grok-5-fast', 'gemini-3-flash'].map(tier),
    ).toEqual(['light', 'light', 'light', 'light', 'light']);
    expect(
      [
        'claude-opus-5-5',
        'claude-fable-5-2',
        'gpt-6-astra',
        'gemini-3-pro',
        'grok-5-heavy',
        'gpt-5.1-codex-max',
      ].map(tier),
    ).toEqual(['deep', 'deep', 'deep', 'deep', 'deep', 'deep']);
    expect(['claude-sonnet-5-5', 'gpt-6-luna', 'grok-4.7', 'o3'].map(tier)).toEqual([
      'standard',
      'standard',
      'standard',
      'standard',
    ]);
  });
});

describe('the model a tier gets', () => {
  const apiKeys = [provider('openai-key', 'openai', { authMode: 'api' })];

  it('uses the newest curated model that fits each available tier', async () => {
    const picker = tiers([...apiKeys, provider('chatgpt', 'openai', { authMode: 'codex' })]);

    expect(await picker.pick('deep')).toMatchObject({
      providerId: 'chatgpt',
      modelId: 'gpt-6.3-astra',
      reasoningEffort: 'high',
    });
    expect(await picker.pick('standard')).toMatchObject({
      providerId: 'chatgpt',
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'medium',
    });
    expect(await picker.pick('light')).toBeNull();
  });

  it('prefers Grok ahead of OpenAI API keys when both offer the tier', async () => {
    const picker = tiers([...apiKeys, provider('grok', 'xai')]);

    expect(await picker.pick('standard')).toEqual({
      providerId: 'grok',
      modelId: 'grok-4.7',
      reasoningEffort: 'medium',
    });
    expect(await picker.pick('deep')).toMatchObject({
      providerId: 'openai-key',
      modelId: 'gpt-6.3-astra',
    });
  });

  it('uses the deep curated model when no premium model is selected', async () => {
    const picker = tiers(apiKeys);

    expect(await picker.pick('premium')).toMatchObject({ modelId: 'gpt-6.3-astra' });
  });

  it('skips a revoked credential and answers nothing when no provider has the tier', async () => {
    const picker = tiers([provider('grok', 'xai', { revokedAt: new Date(now).toISOString() })]);

    expect(await picker.pick('standard')).toBeNull();
  });
});

describe('the tier a subagent gets', () => {
  const work = { name: 'Changelog', role: 'execute', brief: 'Add one line to the changelog.' };
  const answering =
    (choice: string, probability: number): Judge =>
    async () => ({
      tier: {
        type: 'choice',
        choice,
        probabilities: { [choice]: probability },
        confidence: probability,
      },
    });

  it('is the agent’s own pick when it made one, without asking Jev', async () => {
    let asked = false;
    const judge: Judge = async () => {
      asked = true;
      return undefined;
    };

    expect(await chooseTier(judge, { ...work, tier: 'deep' })).toEqual({
      tier: 'deep',
      tierBy: 'agent',
    });
    expect(asked).toBe(false);
  });

  it('is Jev’s pick when Jev is sure enough, and standard otherwise', async () => {
    expect(await chooseTier(answering('light', 0.8), work)).toEqual({
      tier: 'light',
      tierBy: 'jev',
    });
    expect(await chooseTier(answering('light', 0.3), work)).toEqual({
      tier: 'standard',
      tierBy: 'default',
    });
    expect(await chooseTier(async () => undefined, { ...work, tier: 'auto' })).toEqual({
      tier: 'standard',
      tierBy: 'default',
    });
    expect(await chooseTier(undefined, work)).toEqual({ tier: 'standard', tierBy: 'default' });
  });

  it('is never premium unless the agent asked for it', async () => {
    expect(await chooseTier(answering('premium', 0.99), work)).toEqual({
      tier: 'standard',
      tierBy: 'default',
    });
    expect(await chooseTier(answering('light', 0.9), { ...work, tier: 'premium' })).toEqual({
      tier: 'premium',
      tierBy: 'agent',
    });
  });
});

describe('spawning a subagent', () => {
  async function setup() {
    const services = await testServices();
    const profile = await services.profiles.createProfile({
      name: 'Coordinator',
      instructions: 'Help the owner.',
      model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
    });
    const claude = await services.providers.createProvider({
      name: 'Anthropic',
      kind: 'anthropic',
      secret: 'synthetic-anthropic-subscription-token',
      credential: 'subscription',
    });
    const session = await services.sessions.createSession(profile.id, { channel: 'api' });
    const parent = await services.runs.submit(profile.id, session.id, {
      text: 'Ship the release.',
      requestKey: 'parent',
    });
    const asked: string[] = [];
    services.work.useTiers({
      pick: async (tier) => {
        asked.push(tier);
        return { providerId: claude.id, modelId: `claude-${tier}` };
      },
    });

    return { services, profile, session, parent, claude, asked };
  }

  const assignment = {
    role: 'execute' as const,
    name: 'Release notes',
    identity: 'Write release notes.',
    brief: 'Draft the release notes from the merged pull requests.',
  };

  it('freezes the tier’s model on the run and lists what the panel needs', async () => {
    const { services, profile, session, parent, claude, asked } = await setup();

    const child = await services.work.spawnInConversation(
      parent,
      { ...assignment, tier: 'light' },
      'one',
    );
    // Jev has no key here, so a tier left open falls back to standard.
    await services.work.spawnInConversation(parent, { ...assignment, name: 'Checks' }, 'two');

    expect(child).toMatchObject({ tier: 'light', model: 'claude-light' });
    expect(asked).toEqual(['light', 'standard']);
    expect(await services.work.conversationSubagents(profile.id, session.id)).toMatchObject([
      {
        runId: child.runId,
        tier: 'light',
        tierBy: 'agent',
        modelSelection: { providerId: claude.id, modelId: 'claude-light' },
      },
      { name: 'Checks', tier: 'standard', tierBy: 'default' },
    ]);
  });

  it('returns the run it started when the same spawn is retried, without picking again', async () => {
    const { services, parent, asked } = await setup();

    const first = await services.work.spawnInConversation(parent, assignment, 'same');
    const again = await services.work.spawnInConversation(parent, assignment, 'same');

    expect(again.runId).toBe(first.runId);
    expect(asked).toEqual(['standard']);
    await expect(
      services.work.spawnInConversation(parent, { ...assignment, brief: 'Other work.' }, 'same'),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('starts one premium subagent per conversation at a time, the next once it ends', async () => {
    const { services, parent } = await setup();

    const first = await services.work.spawnInConversation(
      parent,
      { ...assignment, tier: 'premium' },
      'premium-one',
    );
    await expect(
      services.work.spawnInConversation(
        parent,
        { ...assignment, name: 'Second look', tier: 'premium' },
        'premium-two',
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('give this work tier "deep"'),
    });
    // The same call retried is the run it started, not a second premium one.
    expect(
      (
        await services.work.spawnInConversation(
          parent,
          { ...assignment, tier: 'premium' },
          'premium-one',
        )
      ).runId,
    ).toBe(first.runId);

    await services.work.cancelInConversation(parent, first.runId);
    const next = await services.work.spawnInConversation(
      parent,
      { ...assignment, name: 'Second look', tier: 'premium' },
      'premium-two',
    );
    expect(next).toMatchObject({ tier: 'premium', status: 'queued' });
  });

  it('starts no more deep subagents at once than the cap, however many are asked for together', async () => {
    const { services, profile, session, parent } = await setup();

    // Calls made in one step run at the same time.
    const results = await Promise.allSettled(
      ['a', 'b', 'c', 'd', 'e'].map((key) =>
        services.work.spawnInConversation(
          parent,
          { ...assignment, name: `Piece ${key}`, tier: 'deep' },
          `deep-${key}`,
        ),
      ),
    );
    const refused = results.filter((result) => result.status === 'rejected');

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
    expect(refused).toHaveLength(2);
    expect(refused[0]).toMatchObject({
      reason: { statusCode: 409, message: expect.stringContaining('tier "standard"') },
    });
    // Light and standard are the tiers for parallel pieces, and are not counted.
    await services.work.spawnInConversation(
      parent,
      { ...assignment, name: 'Piece f', tier: 'standard' },
      'standard-f',
    );
    expect(
      (await services.work.conversationSubagents(profile.id, session.id)).map(
        (child) => child.tier,
      ),
    ).toEqual(['deep', 'deep', 'deep', 'standard']);
  });

  it('runs on the parent’s model when the tier’s model cannot be used', async () => {
    const { services, profile, parent } = await setup();
    services.work.useTiers({
      pick: async () => ({ providerId: '00000000-0000-4000-8000-000000000000', modelId: 'gone' }),
    });

    const child = await services.work.spawnInConversation(parent, assignment, 'fallback');
    const run = await services.runs.run(profile.id, child.runId);

    expect(run.status).toBe('queued');
    expect(run.modelSelection).toEqual(parent.modelSelection);
  });
});
