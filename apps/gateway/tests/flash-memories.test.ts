import { expect, it } from 'vitest';
import { testServices } from './helpers/services.js';

it('rejects legacy temporary writes instead of silently keeping them forever', async () => {
  const services = await testServices();
  const input = {
    instructions: 'Help.',
    model: { provider: 'openai' as const, modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  };
  const profile = await services.profiles.createProfile({ ...input, name: 'Owner' });

  const data = { key: 'deploy', content: 'Deployment in progress.', expectedVersion: 0 };
  for (const legacy of [{ flash: true }, { expiresInHours: 2 }]) {
    await expect(services.memories.remember(profile.id, { ...data, ...legacy })).rejects.toThrow();
  }
  expect(await services.memories.memories(profile.id)).toEqual([]);
});
