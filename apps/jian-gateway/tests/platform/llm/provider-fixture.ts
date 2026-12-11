import { vi } from 'vitest';
import type { ProviderKind } from '../../../src/core/providers/provider.js';
import type { JianDatabase } from '../../../src/platform/database/postgres-database.js';
import { providers } from '../../../src/platform/database/schema.js';
import { ProviderModelGatewayAdapter } from '../../../src/platform/llm/provider-model-gateway.js';
import type { MasterKeyring } from '../../../src/platform/security/master-keyring.js';

export function modelGatewayFixture(kind: ProviderKind, authMode: 'api' | 'subscription') {
  return new ProviderModelGatewayAdapter({
    database: {
      db: {
        select: () => ({
          from: (table: unknown) => ({
            where: () => ({
              limit: async () =>
                table === providers
                  ? [{ id: 'test-account', kind, authMode, baseUrl: 'https://provider.example' }]
                  : [{ envelope: {} }],
            }),
          }),
        }),
      } as unknown as JianDatabase,
    },
    masterKeyring: {
      decryptCredential: vi.fn(() => Buffer.from('synthetic-key')),
    } as unknown as MasterKeyring,
  });
}

export function claudeResponse() {
  const usage = {
    input_tokens: 300,
    output_tokens: 0,
    cache_read_input_tokens: 600,
    cache_creation_input_tokens: 100,
  };
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'test-message',
        type: 'message',
        role: 'assistant',
        model: 'test-model',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 100 },
    },
    { type: 'message_stop' },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    {
      headers: { 'content-type': 'text/event-stream' },
    },
  );
}

export const claudeCatalog = (cost: Record<string, number>) =>
  Response.json({
    anthropic: { models: { 'test-model': { cost } } },
  });
