import { type LanguageModel, simulateReadableStream } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JianDatabase } from '#gateway/database.js';
import { createInference } from '#gateway/features/inference/runner.js';
import type {
  InferenceModelSelection,
  InferenceOptions,
} from '#gateway/features/inference/types.js';
import {
  openProviderCredential,
  type ProviderCredentials,
  refreshCodexAccount,
  selectActiveProvider,
} from '#gateway/features/providers/accounts.js';

vi.mock('#gateway/features/providers/accounts.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#gateway/features/providers/accounts.js')>();
  return {
    ...actual,
    openProviderCredential: vi.fn(),
    refreshCodexAccount: vi.fn(),
    selectActiveProvider: vi.fn(),
  };
});

type ConnectedAccount = Awaited<ReturnType<typeof selectActiveProvider>>;

const testDatabase = {} as JianDatabase;
const testCredentials = {} as ProviderCredentials;

const providerToken = jwtWithAccount('synthetic-chatgpt-account');

function jwtWithAccount(accountId: string) {
  const claims = Buffer.from(
    JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } }),
  ).toString('base64url');
  return `fixture.${claims}.signature`;
}

function accountFixture(
  provider: ConnectedAccount['kind'] = 'openai',
  mode: 'api' | 'subscription' = 'api',
  baseUrl: string | null = null,
) {
  return {
    id: 'provider-account-1',
    tenantId: 'tenant-1',
    kind: provider,
    mode,
    label: `${provider} fixture`,
    active: true,
    baseUrl,
    credential: Buffer.from('encrypted-fixture'),
    credentialVersion: 'credential-version-1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}

function accountsFixture(account = accountFixture(), accessToken = providerToken) {
  vi.clearAllMocks();
  const select = vi.mocked(selectActiveProvider);
  const openCredential = vi.mocked(openProviderCredential);
  const refreshCodex = vi.mocked(refreshCodexAccount);
  select.mockResolvedValue(account);
  openCredential.mockResolvedValue('synthetic-api-key');
  refreshCodex.mockResolvedValue({ token: accessToken, version: 'credential-version-2' });
  return { select, openCredential, refreshCodex };
}

function createTestInference(options: InferenceOptions) {
  return createInference(testDatabase, testCredentials, options);
}

function inferenceOptions(
  createModel: InferenceOptions['createModel'],
  options: Partial<InferenceOptions> = {},
): InferenceOptions {
  return { tenancyMode: 'local', createModel, ...options };
}

function modelWithParts(parts: unknown[], capture?: (options: unknown) => void): LanguageModel {
  return {
    specificationVersion: 'v3',
    provider: 'fixture',
    modelId: 'fixture-model',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('The test model only supports streaming.');
    },
    async doStream(options: unknown) {
      capture?.(options);
      return {
        stream: simulateReadableStream({ chunks: parts as never[] }),
      };
    },
  } as unknown as LanguageModel;
}

function generatedParts(text: string) {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 'text-1' },
    { type: 'text-delta', id: 'text-1', delta: text },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 11, noCache: 8, cacheRead: 2, cacheWrite: 1 },
        outputTokens: { total: 4, text: 3, reasoning: 1 },
      },
    },
  ];
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('Gateway inference', () => {
  it('pins an account and streams plain text, reasoning, multimodal input, and usage', async () => {
    const accounts = accountsFixture();
    let selection: InferenceModelSelection | undefined;
    let credential: string | undefined;
    let prompt: unknown;
    const estimateCost = vi.fn(() => 0.012);
    const inference = createTestInference(
      inferenceOptions(
        (selected, _modelId, secret) => {
          selection = selected;
          credential = secret;
          return modelWithParts(
            [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 'text-1' },
              { type: 'text-delta', id: 'text-1', delta: 'Hello' },
              { type: 'reasoning-start', id: 'reasoning-1' },
              { type: 'reasoning-delta', id: 'reasoning-1', delta: 'Checking the attachment.' },
              {
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: {
                  inputTokens: { total: 11, noCache: 8, cacheRead: 2, cacheWrite: 1 },
                  outputTokens: { total: 4, text: 3, reasoning: 1 },
                },
              },
            ],
            (options) => {
              prompt = (options as { prompt: unknown }).prompt;
            },
          );
        },
        { estimateCost },
      ),
    );

    const selected = await inference.selectAccount('tenant-1', 'openai', 'provider-account-1');
    expect(selected).toEqual({ id: 'provider-account-1', provider: 'openai', mode: 'api' });
    expect(accounts.select).toHaveBeenCalledWith(
      testDatabase,
      'tenant-1',
      'openai',
      'provider-account-1',
    );

    const events = [];
    for await (const event of inference.stream({
      tenantId: 'tenant-1',
      provider: 'openai',
      accountId: selected.id,
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'high',
      maxOutputTokens: 128,
      messages: [
        { role: 'system', content: 'Keep the answer concise.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is in this image?' },
            { type: 'image', data: 'aGVsbG8=', mediaType: 'image/png' },
            { type: 'file', data: 'SGk=', mediaType: 'text/plain', filename: 'note.txt' },
          ],
        },
      ],
    })) {
      events.push(event);
    }

    expect(selection).toEqual({
      id: 'provider-account-1',
      provider: 'openai',
      mode: 'api',
      baseUrl: null,
    });
    expect(credential).toBe('synthetic-api-key');
    expect(prompt).toEqual([
      { role: 'system', content: 'Keep the answer concise.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this image?' },
          { type: 'file', data: Buffer.from('hello'), mediaType: 'image/png' },
          { type: 'text', text: 'note.txt\n\nHi' },
        ],
      },
    ]);
    expect(events).toEqual([
      { type: 'text-delta', text: 'Hello' },
      { type: 'reasoning-delta', text: 'Checking the attachment.' },
      {
        type: 'usage',
        usage: {
          inputTokens: 11,
          outputTokens: 4,
          totalTokens: 15,
          contextInputTokens: 11,
          cachedInputTokens: 2,
          cacheWriteInputTokens: 1,
          costUsd: 0.012,
        },
      },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(estimateCost).toHaveBeenCalledWith({
      provider: 'openai',
      modelId: 'gpt-6.2-sol',
      inputTokens: 11,
      outputTokens: 4,
      cachedInputTokens: 2,
      cacheWriteInputTokens: 1,
    });
  });

  it('uses the Codex account refresh boundary for ChatGPT subscription calls', async () => {
    const accounts = accountsFixture(accountFixture('openai', 'subscription'));
    const createModel = vi.fn((_selection, _modelId, token) => {
      expect(token).toBe(providerToken);
      return modelWithParts(generatedParts('Hello'));
    });
    const inference = createTestInference(inferenceOptions(createModel));

    const events = [];
    for await (const event of inference.stream({
      tenantId: 'tenant-1',
      provider: 'openai',
      accountId: 'provider-account-1',
      modelId: 'gpt-6.2-sol',
      messages: [{ role: 'user', content: 'Hello.' }],
    })) {
      events.push(event);
    }

    expect(accounts.refreshCodex).toHaveBeenCalledOnce();
    expect(accounts.openCredential).not.toHaveBeenCalled();
    expect(createModel).toHaveBeenCalledWith(
      {
        id: 'provider-account-1',
        provider: 'openai',
        mode: 'subscription',
        baseUrl: null,
      },
      'gpt-6.2-sol',
      providerToken,
    );
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
  });

  it('omits estimated cost for fast mode and cancels upstream when the caller aborts', async () => {
    accountsFixture();
    const estimateCost = vi.fn(() => 1);
    const inference = createTestInference(
      inferenceOptions(
        () =>
          modelWithParts([
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 'text-1' },
            { type: 'text-delta', id: 'text-1', delta: 'Hello' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            },
          ]),
        { estimateCost },
      ),
    );

    const events = [];
    for await (const event of inference.stream({
      tenantId: 'tenant-1',
      provider: 'openai',
      modelId: 'gpt-6.2-sol',
      fast: true,
      messages: [{ role: 'user', content: 'Hello.' }],
    })) {
      events.push(event);
    }
    expect(estimateCost).not.toHaveBeenCalled();
    expect(events.find((event) => event.type === 'usage')).toMatchObject({
      usage: { costUsd: null },
    });

    const controller = new AbortController();
    const aborting = createTestInference(
      inferenceOptions(() =>
        modelWithParts([
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 'text-1' },
          { type: 'text-delta', id: 'text-1', delta: 'First chunk' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ]),
      ),
    );
    const iterator = aborting
      .stream({
        tenantId: 'tenant-1',
        provider: 'openai',
        modelId: 'gpt-6.2-sol',
        abortSignal: controller.signal,
        messages: [{ role: 'user', content: 'Hello.' }],
      })
      [Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: 'text-delta', text: 'First chunk' },
      done: false,
    });
    controller.abort();
    await expect(iterator.next()).rejects.toThrow();
  });

  it('generates a short title from the first user message only', async () => {
    accountsFixture();
    let prompt: unknown;
    const inference = createTestInference(
      inferenceOptions((selected, modelId, credential) => {
        expect(selected.id).toBe('provider-account-1');
        expect(modelId).toBe('gpt-6.2-sol');
        expect(credential).toBe('synthetic-api-key');
        return modelWithParts(generatedParts('Title: “Plan for Lisbon”\n'), (options) => {
          prompt = (options as { prompt: unknown }).prompt;
        });
      }),
    );

    await expect(
      inference.generateTitle({
        tenantId: 'tenant-1',
        provider: 'openai',
        modelId: 'gpt-6.2-sol',
        messages: [
          { role: 'system', content: 'Private system instruction.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Plan a long weekend in Lisbon.' },
              { type: 'file', data: 'c2VjcmV0', mediaType: 'text/plain', filename: 'notes.txt' },
            ],
          },
        ],
      }),
    ).resolves.toBe('Plan for Lisbon');
    expect(prompt).toEqual([
      {
        role: 'system',
        content:
          'Write a short conversation title in the user’s language. Use at most eight words. Return only the title, without quotes, markdown, or a prefix.',
      },
      {
        role: 'user',
        content: [{ type: 'text', text: 'Plan a long weekend in Lisbon.\nnotes.txt' }],
      },
    ]);
  });

  it('bounds title generation and rejects Ultra before selecting an account', async () => {
    accountsFixture();
    const hangingModel = {
      specificationVersion: 'v3',
      provider: 'fixture',
      modelId: 'fixture-model',
      supportedUrls: {},
      async doGenerate() {
        throw new Error('The test model only supports streaming.');
      },
      async doStream() {
        return { stream: new ReadableStream() };
      },
    } as unknown as LanguageModel;
    const inference = createTestInference(
      inferenceOptions(() => hangingModel, { titleTimeoutMs: 25 }),
    );

    await expect(
      inference.generateTitle({
        tenantId: 'tenant-1',
        provider: 'openai',
        modelId: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: 'A title that times out.' }],
      }),
    ).rejects.toThrow();

    const unsupportedAccounts = accountsFixture();
    const unsupportedInference = createTestInference(inferenceOptions(() => hangingModel));
    await expect(async () => {
      for await (const _event of unsupportedInference.stream({
        tenantId: 'tenant-1',
        provider: 'openai',
        modelId: 'gpt-6.2-sol',
        reasoningEffort: 'ultra',
        messages: [{ role: 'user', content: 'Hello.' }],
      })) {
        // The unsupported effort must fail before an account or provider is used.
      }
    }).rejects.toThrow('Ultra reasoning requires the agent runtime.');
    expect(unsupportedAccounts.select).not.toHaveBeenCalled();
  });
});

describe('provider model wiring', () => {
  const cases: Array<{
    provider: string;
    mode: 'api' | 'subscription';
    hostname: string;
    baseUrl?: string;
  }> = [
    { provider: 'openai', mode: 'api', hostname: 'api.openai.com' },
    { provider: 'openai', mode: 'subscription', hostname: 'chatgpt.com' },
    { provider: 'anthropic', mode: 'api', hostname: 'api.anthropic.com' },
    { provider: 'anthropic', mode: 'subscription', hostname: 'api.anthropic.com' },
    { provider: 'google', mode: 'api', hostname: 'generativelanguage.googleapis.com' },
    { provider: 'openrouter', mode: 'api', hostname: 'openrouter.ai' },
    { provider: 'groq', mode: 'api', hostname: 'api.groq.com' },
    { provider: 'xai', mode: 'api', hostname: 'api.x.ai' },
    {
      provider: 'openai-compatible',
      mode: 'api',
      hostname: 'models.example.test',
      baseUrl: 'https://models.example.test/v1',
    },
  ];

  it.each(cases)('uses the selected $provider $mode connection', async (testCase) => {
    const requests: Array<{ url: string; headers: Headers; body: string }> = [];
    const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: input instanceof Request ? input.url : input.toString(),
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ''),
      });
      return Response.json(
        { error: { message: 'Synthetic provider rejection.' } },
        { status: 400 },
      );
    });
    vi.stubGlobal('fetch', fetchStub);

    const accounts = accountsFixture(
      accountFixture(
        testCase.provider as ConnectedAccount['kind'],
        testCase.mode,
        testCase.baseUrl ?? null,
      ),
    );
    const inference = createTestInference({ tenancyMode: 'local' });
    const stream = inference.stream({
      tenantId: 'tenant-1',
      provider: testCase.provider as never,
      modelId: 'fixture-model',
      messages: [{ role: 'user', content: 'Hello.' }],
    });

    await expect(async () => {
      for await (const _event of stream) {
        // Drain the stream so the SDK makes the stubbed request.
      }
    }).rejects.toThrow();

    expect(fetchStub).toHaveBeenCalledOnce();
    expect(new URL(requests[0]?.url ?? 'https://invalid').hostname).toBe(testCase.hostname);
    if (testCase.provider === 'openai' && testCase.mode === 'subscription') {
      expect(requests[0]?.headers.get('chatgpt-account-id')).toBe('synthetic-chatgpt-account');
      expect(JSON.parse(requests[0]?.body ?? '{}')).toMatchObject({ store: false, stream: true });
      expect(accounts.refreshCodex).toHaveBeenCalledOnce();
    }
    if (testCase.provider === 'anthropic' && testCase.mode === 'subscription') {
      expect(requests[0]?.headers.get('authorization')).toBe('Bearer synthetic-api-key');
      expect(requests[0]?.headers.get('anthropic-beta')).toContain('claude-code-20250219');
      expect(JSON.parse(requests[0]?.body ?? '{}').system).toContainEqual(
        expect.objectContaining({ text: expect.stringContaining('You are Claude Code') }),
      );
    }
  });
});
