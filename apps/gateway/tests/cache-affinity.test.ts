import { expect, it } from 'vitest';
import { withConversationAffinity, withOpenAiPromptCache } from '../src/agent/cache.js';
import { observeCodex } from '../src/agent/prompt-audit.js';
import { XAI_BASE_URL } from '../src/providers/catalog.js';

const recorder = () => {
  const seen: Headers[] = [];
  const fetcher = (async (_input: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return new Response('{}');
  }) as typeof globalThis.fetch;
  return { seen, fetcher };
};

it('routes every xAI call of a conversation to the server holding its cache', async () => {
  const { seen, fetcher } = recorder();
  const affine = withConversationAffinity(fetcher, XAI_BASE_URL, 'session-1');

  await affine('https://api.x.ai/v1/chat/completions', {
    headers: { authorization: 'Bearer synthetic-key' },
  });

  expect(seen[0]?.get('x-grok-conv-id')).toBe('session-1');
  expect(seen[0]?.get('authorization')).toBe('Bearer synthetic-key');
});

it('sends no conversation id to any other provider', async () => {
  const { fetcher } = recorder();

  expect(withConversationAffinity(fetcher, 'https://example.test/v1', 'session-1')).toBe(fetcher);
});

it('distinguishes append-only reuse from changed tools and isolates conversations', async () => {
  const audit = observeCodex(recorder().fetcher);
  const send = async (session: string, input: string[], tools = ['read']) => {
    const key = withOpenAiPromptCache(undefined, 'profile', 'openai-codex', 'model', session)
      ?.openai?.promptCacheKey;
    await audit.send('https://example.test', {
      body: JSON.stringify({ prompt_cache_key: key, tools, input }),
    });
    return audit.take();
  };
  expect(await send('a', ['private message'])).toMatchObject({ divergence: 'cold' });
  expect(await send('b', ['private message'])).toMatchObject({ divergence: 'cold' });
  const appended = await send('a', ['private message', 'answer']);
  expect(appended).toMatchObject({ divergence: 'append', sharedItems: 1 });
  expect(JSON.stringify(appended)).not.toContain('private message');
  expect(await send('a', ['private message', 'change'])).toMatchObject({
    divergence: 'input',
    sharedItems: 1,
  });
  expect(await send('a', ['private message'], ['write'])).toMatchObject({
    divergence: 'tools',
    sharedItems: 0,
  });
});
