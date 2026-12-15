import { createHash, createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { ReadAgents } from '../../../src/core/agents/read-agents.js';
import type { Channel, Contact } from '../../../src/core/channels/channel.js';
import {
  type CommunicationRunner,
  communicationKey,
} from '../../../src/core/communications/runner.js';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type {
  ChatStreamInput,
  LlmEvent,
  ProviderModelGateway,
} from '../../../src/core/llm/ports.js';
import { StreamAgentTurn } from '../../../src/core/llm/stream-agent-turn.js';
import { AgentMemories } from '../../../src/core/memories/agent-memories.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';
import { ProvisionTenant } from '../../../src/core/tenancy/provision-tenant.js';
import { ResolveTenant } from '../../../src/core/tenancy/resolve-tenant.js';
import { ChannelService } from '../../../src/platform/channels/channel-service.js';
import { WebChannelTransports } from '../../../src/platform/channels/web-transports.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import { PostgresAgentRepository } from '../../../src/platform/database/postgres-agent-repository.js';
import { PostgresAutonomyStore } from '../../../src/platform/database/postgres-autonomy-store.js';
import { PostgresConversationFiles } from '../../../src/platform/database/postgres-conversation-files.js';
import { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { PostgresGeneratedMediaStore } from '../../../src/platform/database/postgres-generated-media-store.js';
import { PostgresLlmConversationRepository } from '../../../src/platform/database/postgres-llm-conversation-repository.js';
import { PostgresMemoryRepository } from '../../../src/platform/database/postgres-memory-repository.js';
import { PostgresTenantRepository } from '../../../src/platform/database/postgres-tenant-repository.js';
import { communicationRunner } from '../../../src/platform/database/run-communication.js';
import {
  channelAuth,
  channelConnections,
  providers,
  secrets,
} from '../../../src/platform/database/schema.js';
import { AutonomyController } from '../../../src/platform/http/controllers/autonomy-controller.js';
import { ChannelsController } from '../../../src/platform/http/controllers/channels-controller.js';
import { ConversationFilesController } from '../../../src/platform/http/controllers/conversation-files-controller.js';
import { OpenAiChannelController } from '../../../src/platform/http/controllers/openai-channel-controller.js';
import { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';
import { JianLogger } from '../../../src/platform/logging/jian-logger.js';
import { MasterKeyring } from '../../../src/platform/security/master-keyring.js';
import { JianTenantTokenCodec } from '../../../src/platform/tenancy/jian-tenant-token-codec.js';
import { embeddedDatabaseTimeout, reservePort } from './helpers.js';

type LinkedSocket = {
  ev: EventEmitter;
  restoredFixture?: string;
  user?: { id: string };
  end: () => void;
  logout: () => Promise<void>;
  profilePictureUrl: (jid: string) => Promise<string | undefined>;
  sendPresenceUpdate: (state: string, address: string) => Promise<void>;
  chatModify: (action: unknown, address: string) => Promise<void>;
  sendMessage: (
    address: string,
    content: { text?: string; image?: Buffer; audio?: Buffer },
  ) => Promise<{ key: { id: string } }>;
};
const linked = vi.hoisted(() => ({
  sockets: [] as LinkedSocket[],
  chatChanges: [] as { action: unknown; address: string }[],
  presence: [] as { state: string; address: string }[],
  sent: [] as { address: string; text?: string; image?: Buffer; audio?: Buffer }[],
}));
vi.mock('baileys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('baileys')>()),
  downloadContentFromMessage: async ({ directPath }: { directPath: string }) =>
    Readable.from([Buffer.from(directPath)]),
  default: (config: { auth?: { creds?: { fixtureSyncState?: string } } }) => {
    const socket: LinkedSocket = {
      ev: new EventEmitter(),
      restoredFixture: config.auth?.creds?.fixtureSyncState,
      end: () => {},
      logout: async () => {},
      profilePictureUrl: async (jid) =>
        jid === '15005550101@s.whatsapp.net'
          ? 'https://pps.whatsapp.net/photos/example.jpg'
          : undefined,
      chatModify: async (action, address) => {
        linked.chatChanges.push({ action, address });
      },
      sendPresenceUpdate: async (state, address) => {
        linked.presence.push({ state, address });
      },
      sendMessage: async (address, content) => {
        linked.sent.push({ address, ...content });
        return { key: { id: 'fixture-whatsapp-message' } };
      },
    };
    linked.sockets.push(socket);
    return socket;
  },
}));

it(
  'authenticates channels, holds unknown contacts, and delivers approved messages once',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jian-channel-test-'));
    const config: JianGatewayConfig = {
      HOST: '127.0.0.1',
      PORT: 0,
      DATABASE_PORT: await reservePort(),
      DATABASE_DIR: directory,
      TENANCY_MODE: 'cloud',
      CLOUD_PROVISIONING_TOKEN: 'synthetic-channel-provision-token',
      JIAN_MASTER_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      LOG_LEVEL: 'silent',
    };
    const logger = new JianLogger({ config });
    const database = new PostgresDatabase({ config, logger });
    const repository = new PostgresTenantRepository({ database });
    const tokenCodec = new JianTenantTokenCodec();
    const auth = { tenantRepository: repository, tenantTokenCodec: tokenCodec };
    const turns = new PostgresLlmConversationRepository({ database });
    const readAgents = new ReadAgents({
      agentRepository: new PostgresAgentRepository({ database }),
    });
    const memories = new AgentMemories({
      readAgents,
      memoryRepository: new PostgresMemoryRepository({ database }),
    });
    const autonomyStore = new PostgresAutonomyStore({ database });
    const conversationFiles = new PostgresConversationFiles(database.db);
    const speech = Buffer.alloc(16044);
    speech.write('RIFF');
    speech.writeUInt32LE(16036, 4);
    speech.write('WAVEfmt ', 8);
    speech.writeUInt32LE(16, 16);
    speech.writeUInt16LE(1, 20);
    speech.writeUInt16LE(1, 22);
    speech.writeUInt32LE(8000, 24);
    speech.writeUInt32LE(16000, 28);
    speech.writeUInt16LE(2, 32);
    speech.writeUInt16LE(16, 34);
    speech.write('data', 36);
    speech.writeUInt32LE(16000, 40);
    for (let i = 0; i < 8000; i++) speech.writeInt16LE(Math.sin(i / 8) * 10000, 44 + i * 2);
    let modelUsed: ChatStreamInput | undefined;
    const provider = {
      async *stream(input: ChatStreamInput): AsyncIterable<LlmEvent> {
        const content = input.messages.findLast((message) => message.role === 'user')?.content;
        if (content === 'Send the same files again.') {
          modelUsed = input;
          const last = input.messages.at(-1);
          if (last?.role !== 'tool') {
            yield {
              type: 'tool-call',
              toolName: 'list_conversation_files',
              toolCallId: 'list',
              input: {},
            };
          } else if (Array.isArray(last.content)) {
            const part = last.content[0];
            if (part?.type === 'tool-result' && part.toolName === 'list_conversation_files') {
              const { files } = part.output as {
                files: { id: string; origin: string; mimeType: string }[];
              };
              for (const type of ['audio/wav', 'image/png', 'image/jpeg']) {
                const file = files.find((f) => f.mimeType === type);
                if (!file) throw new Error('Missing saved attachment.');
                yield {
                  type: 'tool-call',
                  toolName: 'send_conversation_file',
                  toolCallId: `send-${file.id}`,
                  input: { id: file.id },
                };
              }
            } else {
              yield { type: 'text-delta', text: 'Attached.' };
              yield { type: 'finish', reason: 'stop' };
              return;
            }
          }
          yield { type: 'finish', reason: 'tool-calls' };
          return;
        }
        if (typeof content === 'string' && content.startsWith('Check this document.')) {
          yield { type: 'text-delta', text: 'Please resend it.' };
          yield { type: 'finish', reason: 'stop' };
          return;
        }
        if (Array.isArray(content)) {
          const image = content.find((part) => part.type === 'image');
          const audio = content.find((part) => part.type === 'file');
          if (
            image &&
            Buffer.from(image.data, 'base64').toString() === 'photo' &&
            content.some((part) => part.type === 'text' && part.text === 'Paint this.')
          ) {
            if (input.messages.at(-1)?.role !== 'tool') {
              yield {
                type: 'tool-call',
                toolName: 'generate_image',
                toolCallId: 'picture',
                input: { prompt: 'A garden' },
              };
              yield {
                type: 'tool-call',
                toolName: 'generate_speech',
                toolCallId: 'speech',
                input: { text: 'A garden.' },
              };
              yield { type: 'finish', reason: 'tool-calls' };
              return;
            }
          } else if (
            audio &&
            Buffer.from(audio.data, 'base64').toString().includes('Water the garden.')
          ) {
            yield { type: 'text-delta', text: 'Watering noted.' };
          } else throw new Error('Unexpected attachment.');
          yield { type: 'finish', reason: 'stop' };
          return;
        }
        const result = input.messages.some((message) => message.role === 'tool');
        if (!result) {
          yield {
            type: 'tool-call',
            toolName: 'call_memory_tool',
            toolCallId: 'save-note',
            input: {
              id: 'memory.remember',
              arguments: { key: 'garden', expectedVersion: 0, content: 'Open the side vent.' },
            },
          };
          yield {
            type: 'tool-call',
            toolName: 'browser_open',
            toolCallId: 'inspect',
            input: { address: 'https://garden.example' },
          };
          yield {
            type: 'tool-call',
            toolName: 'ask_user',
            toolCallId: 'confirm',
            input: { question: 'Which vent?' },
          };
        } else yield { type: 'text-delta', text: 'Received: Open the side vent.' };
        yield {
          type: 'usage',
          usage: {
            inputTokens: 10,
            outputTokens: 10,
            totalTokens: 20,
            cachedInputTokens: 0,
            costUsd: null,
          },
        };
        yield { type: 'finish', reason: result ? 'stop' : 'tool-calls' };
      },
    };
    const completeChat = new CompleteChat({
      providerModelGateway: provider as unknown as ProviderModelGateway,
    });
    const gatewayDefaults = {
      conversationModel: async () => ({
        provider: 'openai' as const,
        modelId: 'garden-model',
        accountId: '10000000-0000-4000-8000-000000000001',
      }),
    };
    const stream = new StreamAgentTurn({
      readAgents,
      completeChat,
      gatewayDefaults,
      conversationRepository: turns,
      generateConversationTitle: { saveInitial: async () => {} },
      agentRuntime: new AgentRuntime(
        completeChat,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          forTurn: async (scope) => ({
            spec: {
              name: 'generate_image',
              description: 'Generate an image',
              inputSchema: { type: 'object' },
            },
            execute: async () => ({
              imageId: await new PostgresGeneratedMediaStore(database.db, 'image', [
                'image/png',
              ]).save(scope, { bytes: Buffer.from('garden'), mimeType: 'image/png' }),
            }),
          }),
        },
        {
          forTurn: async (scope) => ({
            spec: {
              name: 'generate_speech',
              description: 'Generate speech',
              inputSchema: { type: 'object' },
            },
            execute: async () => ({
              audioId: await new PostgresGeneratedMediaStore(database.db, 'audio', [
                'audio/wav',
              ]).save(scope, { bytes: speech, mimeType: 'audio/wav' }, 'A garden.'),
            }),
          }),
        },
        memories,
        { autonomyStore, conversationFiles },
      ),
    });
    const channelTurn = communicationRunner({ database, gatewayDefaults, stream: () => stream });
    const runs: string[] = [];
    const senders = new Map<string, Parameters<CommunicationRunner>[0]['sender']>();
    const runner: CommunicationRunner = async (request) => {
      senders.set(request.text, request.sender);
      if (request.sender?.channel === 'whatsapp') return channelTurn(request);
      const turn = await turns.startTurn({
        ...request,
        provider: 'openai-compatible',
        modelId: 'fictional-channel-model',
        messages: [{ role: 'user', content: request.text }],
        request: {
          id: communicationKey(request.source, request.requestId),
          fingerprintInput: request.text,
        },
        historyBudget: { messages: 20, bytes: 10_000 },
      });
      if (!turn) throw new Error('Could not start a fixture turn.');
      const text = `Received: ${request.text}`;
      runs.push(request.text);
      await request.onText?.(text);
      await turns.completeTurn({
        ...request,
        conversationId: turn.conversationId,
        runId: turn.runId,
        attemptId: turn.attemptId,
        generatedMessages: [{ role: 'assistant', content: text }],
        output: text,
        usage: {
          inputTokens: 10,
          outputTokens: 10,
          totalTokens: 20,
          cachedInputTokens: 0,
          costUsd: null,
        },
      });
      return { text, conversationId: turn.conversationId, runId: turn.runId };
    };
    let hookSecret = '';
    const telegram: unknown[] = [];
    const actions: unknown[] = [];
    const email: unknown[] = [];
    const transport = new WebChannelTransports(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (path.endsWith('/getUserProfilePhotos') && payload.user_id === 100)
        return Response.json({ ok: true, result: { photos: [[{ file_id: 'fixture' }]] } });
      if (path.endsWith('/getFile') && payload.file_id === 'fixture')
        return Response.json({ ok: true, result: { file_path: 'photos/example.jpg' } });
      if (path.endsWith('/photos/example.jpg'))
        return new Response(new Uint8Array([255, 216, 255, 224, 255, 217]));
      if (path.endsWith('/getMe'))
        return Response.json({ ok: true, result: { id: 12345, username: 'garden_bot' } });
      if (path.endsWith('/setWebhook')) {
        hookSecret = payload.secret_token;
        expect(payload.url).toMatch(/^https:\/\/gateway.example\/hooks\/telegram\//);
        return Response.json({ ok: true, result: true });
      }
      if (path.endsWith('/sendChatAction')) {
        actions.push(payload);
        // A rejected presence update must not prevent the reply.
        return Response.json({ ok: false }, { status: 429 });
      }
      if (path.endsWith('/sendMessage')) {
        telegram.push(payload);
        return Response.json({ ok: true, result: { message_id: 22 } });
      }
      if (path.endsWith('/emails/receiving/email_fixture'))
        return Response.json({
          from: 'Alex <alex@example.com>',
          to: ['garden@example.com'],
          subject: 'A question',
          text: 'When do we water?',
          message_id: '<original@example.com>',
        });
      if (path === '/emails') {
        email.push(payload);
        return Response.json({ id: 'fictional-email-delivery' });
      }
      throw new Error('The fixture did not expect this provider request.');
    });
    const service = new ChannelService(
      database,
      new MasterKeyring(config.JIAN_MASTER_KEY),
      runner,
      logger,
      {
        transcribe: async (_tenant, input) =>
          input.mediaType === 'audio/ogg' &&
          Buffer.from(input.data, 'base64').toString() === 'voice'
            ? 'Water the garden.'
            : '',
      },
      transport,
    );
    const server = new JianHttpServer({
      config,
      controllers: [
        new AutonomyController({ autonomyStore }),
        new ConversationFilesController({ conversationFiles }),
        new ChannelsController(service),
        new OpenAiChannelController(service),
      ],
      resolveTenant: new ResolveTenant(auth),
    });

    try {
      await database.migrate();
      const provision = new ProvisionTenant({ ...auth, logger });
      const owner = await provision.execute('fictionalowner');
      const outsider = await provision.execute('fictionaloutsider');
      const agents = new PostgresAgentRepository({ database });
      const [agent] = await agents.list(owner.tenantId);
      if (!agent) throw new Error('The owner has no starter agent.');
      await server.start();
      service.start();

      const base = `/v1/agents/${agent.id}`;
      const http = (
        path: string,
        {
          method = 'GET',
          token,
          payload,
          headers,
        }: {
          method?: string;
          token?: string;
          payload?: unknown;
          headers?: Record<string, string>;
        } = {},
      ) =>
        fetch(`${server.address}${path}`, {
          method,
          headers: {
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
          },
          body: payload === undefined ? undefined : JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
      const create = async (payload: unknown) => {
        const response = await http(`${base}/channels`, {
          method: 'POST',
          token: owner.token,
          payload,
        });
        expect(response.status).toBe(201);
        return response.json() as Promise<{ channel: Channel; token?: string }>;
      };
      const list = async () => {
        const response = await http(`${base}/contacts`, { token: owner.token });
        expect(response.status).toBe(200);
        return response.json() as Promise<Contact[]>;
      };
      const contact = async (channel: Channel, address?: string) => {
        const found = (await list()).find(
          (entry) => entry.channelId === channel.id && (!address || entry.address === address),
        );
        if (!found) throw new Error(`Expected a ${channel.type} contact.`);
        return found;
      };
      const patch = (id: string, payload: unknown, token = owner.token) =>
        http(`${base}/contacts/${id}`, { method: 'PATCH', token, payload });

      expect((await http(`${base}/channels`)).status).toBe(401);
      expect((await http(`${base}/channels`, { token: outsider.token })).status).toBe(404);
      const botToken = '12345:synthetic_bot_token_only';
      const { channel: telegramChannel } = await create({
        type: 'telegram',
        botToken,
        webhookBaseUrl: 'https://gateway.example',
      });
      const listResponse = await http(`${base}/channels`, { token: owner.token });
      expect(await listResponse.text()).not.toContain(botToken);
      const encrypted = await database.db
        .select()
        .from(secrets)
        .where(eq(secrets.tenantId, owner.tenantId));
      expect(encrypted).toHaveLength(1);
      expect(JSON.stringify(encrypted)).not.toContain(botToken);

      const telegramPath = telegramChannel.webhookPath ?? '';
      const telegramMessage = {
        update_id: 1,
        message: {
          message_id: 12,
          chat: { id: 100, type: 'private' },
          from: { id: 100, first_name: 'Ada' },
          text: 'Bring two pots.',
        },
      };
      const sendTelegram = (payload: unknown, secret: string) =>
        http(telegramPath, {
          method: 'POST',
          payload,
          headers: { 'x-telegram-bot-api-secret-token': secret },
        });
      expect((await sendTelegram(telegramMessage, 'wrong')).status).toBe(401);
      const duplicate = await Promise.all([
        sendTelegram(telegramMessage, hookSecret),
        sendTelegram(telegramMessage, hookSecret),
      ]);
      expect(duplicate.map(({ status }) => status)).toEqual([202, 202]);
      const pending = await contact(telegramChannel);
      expect(pending.status).toBe('pending');
      expect(actions).toEqual([]);
      expect(runs).toEqual([]);
      expect((await patch(pending.id, { status: 'approved' }, outsider.token)).status).toBe(404);
      expect((await patch(pending.id, { status: 'approved' })).status).toBe(200);
      await expect
        .poll(() => telegram, { timeout: 5000 })
        .toEqual([{ chat_id: '100', text: 'Received: Bring two pots.' }]);
      expect(actions).toContainEqual({ chat_id: '100', action: 'typing' });
      expect(runs).toEqual(['Bring two pots.']);
      const avatarPath = `${base}/contacts/${pending.id}/avatar`;
      expect((await http(avatarPath, { token: outsider.token })).status).toBe(404);
      await expect
        .poll(async () => (await http(avatarPath, { token: owner.token })).json(), {
          timeout: 7000,
        })
        .toMatchObject({ avatar: 'data:image/jpeg;base64,/9j/4P/Z', pending: false });
      expect(await contact(telegramChannel)).not.toHaveProperty('avatar');
      expect((await patch(pending.id, { status: 'blocked' })).status).toBe(200);
      expect((await sendTelegram({ ...telegramMessage, update_id: 2 }, hookSecret)).status).toBe(
        202,
      );

      const group = {
        ...telegramMessage.message,
        chat: { id: -250, type: 'group', title: 'Greenhouse' },
      };
      expect((await sendTelegram({ update_id: 3, message: group }, hookSecret)).status).toBe(202);
      const room = await contact(telegramChannel, '-250');
      expect((await patch(room.id, { status: 'approved' })).status).toBe(200);
      expect((await patch(room.id, { isOwner: true })).status).toBe(400);
      expect((await patch(pending.id, { isOwner: true })).status).toBe(400);
      expect(
        (
          await sendTelegram(
            {
              update_id: 4,
              message: {
                ...group,
                text: '@garden_bot Check the beds.',
                entities: [{ type: 'mention', offset: 0, length: 11 }],
              },
            },
            hookSecret,
          )
        ).status,
      ).toBe(202);
      await expect.poll(() => telegram, { timeout: 5000 }).toHaveLength(2);
      expect(runs).toEqual(['Bring two pots.', '@garden_bot Check the beds.']);

      const key = Buffer.alloc(32, 14);
      const { channel: emailChannel } = await create({
        type: 'email',
        address: 'garden@example.com',
        apiKey: 're_synthetic_fake_key_only',
        webhookSecret: `whsec_${key.toString('base64')}`,
      });
      const notice = {
        type: 'email.received',
        data: { email_id: 'email_fixture', to: ['garden@example.com'] },
      };
      const time = String(Math.floor(Date.now() / 1000));
      const signed = createHmac('sha256', key)
        .update(`evt_fixture.${time}.${JSON.stringify(notice)}`)
        .digest('base64');
      const webhook = (payload: unknown) =>
        http(emailChannel.webhookPath ?? '', {
          method: 'POST',
          payload,
          headers: {
            'svix-id': 'evt_fixture',
            'svix-timestamp': time,
            'svix-signature': `v1,${signed}`,
          },
        });
      expect((await webhook({ ...notice, extra: true })).status).toBe(401);
      expect((await webhook(notice)).status).toBe(202);
      expect((await patch((await contact(emailChannel)).id, { status: 'approved' })).status).toBe(
        200,
      );
      await expect
        .poll(() => email, { timeout: 5000 })
        .toEqual([
          {
            from: 'garden@example.com',
            to: ['alex@example.com'],
            text: 'Received: When do we water?',
            subject: 'Re: A question',
            headers: {
              'In-Reply-To': '<original@example.com>',
              References: '<original@example.com>',
            },
          },
        ]);

      const { channel: api, token } = await create({ type: 'api' });
      if (!token) throw new Error('The API channel did not return an API key.');
      const modelPath = '/openai/v1/models';
      const completionPath = '/openai/v1/chat/completions';
      expect((await http(modelPath, { token: owner.token })).status).toBe(401);
      await expect((await http(modelPath, { token })).json()).resolves.toMatchObject({
        data: [{ id: 'default' }],
      });
      const payload = {
        model: 'default',
        messages: [{ role: 'user', content: 'Describe the greenhouse.' }],
      };
      const complete = (extra = {}) =>
        http(completionPath, { token, method: 'POST', payload: { ...payload, ...extra } });
      expect((await complete()).status).toBe(403);
      expect(
        (await patch((await contact(api, 'direct:default')).id, { status: 'approved' })).status,
      ).toBe(200);
      await expect((await complete()).json()).resolves.toMatchObject({
        choices: [{ message: { content: 'Received: Describe the greenhouse.' } }],
      });
      const streamed = await complete({ stream: true });
      expect(streamed.headers.get('content-type')).toContain('text/event-stream');
      expect(await streamed.text()).toContain('data: [DONE]');
      expect((await complete({ jian_group: { id: 'garden' } })).status).toBe(409);
      const ingress = api.webhookPath ?? '';
      const event = {
        id: 'api-group-fixture',
        address: 'garden',
        scope: 'group',
        actor: 'alex',
        mentioned: true,
        text: 'Confirm the watering plan.',
      };
      expect((await http(ingress, { token, method: 'POST', payload: event })).status).toBe(202);
      expect(
        (await patch((await contact(api, 'group:garden')).id, { status: 'approved' })).status,
      ).toBe(200);
      const resultPath = `${ingress}?messageId=${event.id}`;
      expect((await http(resultPath)).status).toBe(401);
      const [outsiderAgent] = await agents.list(outsider.tenantId);
      if (!outsiderAgent) throw new Error('The other tenant has no starter agent.');
      const anotherKey = await http(`/v1/agents/${outsiderAgent.id}/channels`, {
        token: outsider.token,
        method: 'POST',
        payload: { type: 'api' },
      });
      expect(anotherKey.status).toBe(201);
      const { token: foreignKey } = (await anotherKey.json()) as { token: string };
      expect((await http(resultPath, { token: foreignKey })).status).toBe(404);

      await expect
        .poll(async () => (await http(resultPath, { token })).json(), { timeout: 5000 })
        .toEqual({ status: 'submitted', text: 'Received: Confirm the watering plan.' });

      const { channel: whatsapp } = await create({ type: 'whatsapp' });
      const pairingPath = `${base}/channels/${whatsapp.id}/connection`;
      await expect.poll(() => linked.sockets.length, { timeout: 5000 }).toBe(1);
      const pairing = () =>
        http(pairingPath, { token: owner.token }).then((response) => response.json());
      const rejected = linked.sockets[0];
      if (!rejected) throw new Error('The linked device did not open.');
      rejected.ev.emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { output: { statusCode: 405 } } },
      });
      await expect
        .poll(pairing)
        .toMatchObject({ status: 'error', qr: null, error: expect.stringContaining('405') });
      expect((await http(pairingPath, { method: 'POST', token: owner.token })).status).toBe(200);
      await expect.poll(() => linked.sockets.length, { timeout: 5000 }).toBe(2);
      const socket = linked.sockets[1];
      if (!socket) throw new Error('The linked device did not restart.');
      socket.ev.emit('connection.update', { qr: 'synthetic-pairing-value' });
      await expect
        .poll(pairing, { timeout: 5000 })
        .toMatchObject({ status: 'qr', qr: expect.stringMatching(/^data:image\/png;base64,/) });
      const [state] = await database.db
        .select()
        .from(channelConnections)
        .where(eq(channelConnections.channelId, whatsapp.id));
      expect(state?.qr).toMatchObject({ ciphertext: expect.any(String) });
      socket.user = { id: '15005550100@s.whatsapp.net' };
      socket.ev.emit('connection.update', { connection: 'open' });
      await expect
        .poll(pairing, { timeout: 5000 })
        .toMatchObject({ status: 'connected', accountId: socket.user.id, qr: null });
      socket.ev.emit('messages.upsert', {
        messages: [
          {
            key: { remoteJid: '15005550101@s.whatsapp.net', id: 'message_fixture' },
            message: { conversation: 'Open the side vent.' },
          },
        ],
      });
      await expect
        .poll(() => list(), { timeout: 5000 })
        .toEqual(expect.arrayContaining([expect.objectContaining({ channelId: whatsapp.id })]));
      const wa = await contact(whatsapp);
      expect(linked.presence).toEqual([]);
      expect((await patch(wa.id, { linkTo: room.id })).status).toBe(400);
      expect((await patch(wa.id, { linkTo: pending.id }, outsider.token)).status).toBe(404);
      expect((await patch(wa.id, { linkTo: pending.id })).status).toBe(200);
      const { personId } = await contact(whatsapp);
      expect(personId).toBeTruthy();
      expect(await contact(telegramChannel, '100')).toMatchObject({ personId, status: 'blocked' });
      expect((await contact(whatsapp)).status).toBe('pending');
      expect((await patch(wa.id, { status: 'approved' })).status).toBe(200);
      const scope = { tenantId: owner.tenantId, agentId: agent.id };
      await expect
        .poll(async () => (await contact(whatsapp)).conversationId, { timeout: 6000 })
        .toBeTruthy();
      const id = (await contact(whatsapp)).conversationId;
      if (!id) throw new Error('Missing WhatsApp thread.');
      expect(await turns.list(owner.tenantId, agent.id)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id, channel: 'whatsapp' })]),
      );
      const browserPath = `${base}/conversations/${id}/channel-browser`;
      const claim = async (token = owner.token) =>
        (await (await http(browserPath, { method: 'POST', token })).json()).request;
      expect(await claim(outsider.token)).toBeNull();
      let requestId = '';
      await expect
        .poll(
          async () => {
            const browser = await claim();
            requestId = browser?.requestId;
            return browser?.command.tool;
          },
          { timeout: 5000 },
        )
        .toBe('browser_open');
      expect(await claim()).toBeNull();
      const answer = {
        requestId,
        reply: { result: 'Opened' },
      };
      expect(
        (
          await http(`${browserPath}/results`, {
            method: 'POST',
            token: outsider.token,
            payload: answer,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await http(`${browserPath}/results`, {
            method: 'POST',
            token: owner.token,
            payload: answer,
          })
        ).status,
      ).toBe(200);
      const thread = { ...scope, conversationId: id };
      await expect
        .poll(async () => (await autonomyStore.read(thread)).requests[0]?.kind, { timeout: 5000 })
        .toBe('question');
      const [decision] = (await autonomyStore.read(thread)).requests;
      if (!decision) throw new Error('Missing decision');
      expect(
        (await turns.list(owner.tenantId, agent.id)).find((item) => item.id === id)?.status,
      ).toBe('pending');
      expect(
        (await turns.read(owner.tenantId, agent.id, id))?.some(
          (item) => item.role === 'tool' && item.inProgress,
        ),
      ).toBe(true);
      await sendTelegram(
        {
          update_id: 9,
          message: {
            ...group,
            text: '@garden_bot Check the garden.',
            entities: [{ type: 'mention', offset: 0, length: 11 }],
          },
        },
        hookSecret,
      );
      await expect.poll(() => telegram, { timeout: 5000 }).toHaveLength(3);
      expect(linked.presence.at(-1)).toEqual({
        state: 'composing',
        address: '15005550101@s.whatsapp.net',
      });
      expect(linked.sent).toHaveLength(0);
      await autonomyStore.update(thread, {
        action: 'answer',
        id: decision.id,
        answer: 'The side vent.',
      });
      await expect
        .poll(() => linked.sent, { timeout: 5000 })
        .toEqual([
          { address: '15005550101@s.whatsapp.net', text: 'Received: Open the side vent.' },
        ]);
      await expect
        .poll(
          async () =>
            (await http(`${base}/contacts/${wa.id}/avatar`, { token: owner.token })).json(),
          { timeout: 7000 },
        )
        .toMatchObject({ avatar: 'data:image/jpeg;base64,/9j/4P/Z', pending: false });
      expect(senders.get('Open the side vent.')).toEqual({
        contactId: wa.id,
        personId,
        channel: 'whatsapp',
        group: false,
        isOwner: false,
      });
      expect((await memories.read(scope, 'garden')).content).toBe('Open the side vent.');
      const transcript = await turns.read(owner.tenantId, agent.id, id);
      expect(transcript?.some((row) => row.role === 'tool')).toBe(true);
      const address = '15005550101@s.whatsapp.net';
      expect(linked.presence.at(-1)).toEqual({ state: 'paused', address });
      const attachment = (directPath: string, mimetype: string) => ({
        directPath,
        mimetype,
        mediaKey: Buffer.alloc(32),
        fileSha256: createHash('sha256').update(directPath).digest(),
      });
      const photo = {
        key: { remoteJid: address, id: 'photo' },
        message: { imageMessage: { ...attachment('photo', 'image/jpeg'), caption: 'Paint this.' } },
      };
      const voice = {
        key: { remoteJid: address, id: 'voice' },
        message: { audioMessage: { ...attachment('voice', 'audio/ogg; codecs=opus'), ptt: true } },
      };
      const corrupt = {
        key: { remoteJid: address, id: 'damaged' },
        message: {
          documentMessage: {
            ...attachment('wrong digest', 'application/pdf'),
            directPath: 'document',
            caption: 'Check this document.',
          },
        },
      };
      socket.ev.emit('messages.upsert', { messages: [photo, photo, corrupt, voice] });
      await expect
        .poll(() => linked.sent, { timeout: 10000 })
        .toEqual(
          expect.arrayContaining([
            { address, image: Buffer.from('garden'), mimetype: 'image/png' },
            expect.objectContaining({
              address,
              audio: expect.any(Buffer),
              mimetype: 'audio/ogg; codecs=opus',
              ptt: true,
              seconds: 1,
              waveform: expect.any(Uint8Array),
            }),
            { address, text: 'Watering noted.' },
            { address, text: 'Please resend it.' },
          ]),
        );
      expect(linked.sent.filter((item) => item.image)).toHaveLength(1);
      const note = linked.sent.find((item) => item.audio)?.audio;
      expect(note?.subarray(0, 4).toString()).toBe('OggS');
      expect(note?.includes('OpusHead')).toBe(true);
      const fileScope = { ...scope, conversationId: id };
      const originals = await conversationFiles.list(fileScope, 0, 20);
      expect(originals).toHaveLength(4);
      const received = originals.find(
        (file) => file.mimeType === 'audio/ogg' && file.origin === 'received',
      );
      expect(received).toBeDefined();
      const history = await turns.read(owner.tenantId, agent.id, id);
      expect(history?.filter((message) => message.receivedAudio)).toEqual([
        expect.objectContaining({
          role: 'user',
          receivedAudio: { id: received?.id, mediaType: 'audio/ogg' },
        }),
      ]);
      const picture = originals.find((file) => file.mimeType === 'image/png');
      if (!picture) throw new Error('Missing original image');
      for (const denied of [
        { tenantId: outsider.tenantId },
        { agentId: picture.id },
        { conversationId: picture.id },
      ]) {
        expect(
          await conversationFiles.read({ ...fileScope, ...denied }, picture.id),
        ).toBeUndefined();
      }
      const downloadPath = `${base}/conversations/${id}/files/${picture.id}`;
      expect((await http(downloadPath, {})).status).toBe(401);
      expect((await http(downloadPath, { token: outsider.token })).status).toBe(404);
      expect(await (await http(downloadPath, { token: owner.token })).text()).toBe('garden');
      const model = {
        provider: 'openai' as const,
        accountId: '10000000-0000-4000-8000-000000000002',
        modelId: 'orchard',
        reasoningEffort: 'high',
        fast: true,
      };
      const controlPath = `${base}/conversations/${id}/control`;
      const saveModel = () =>
        http(controlPath, {
          method: 'POST',
          payload: { action: 'channel-model', model },
          token: owner.token,
        });
      expect((await saveModel()).status).toBe(409);
      await database.db.insert(providers).values({
        tenantId: owner.tenantId,
        id: model.accountId,
        name: 'Orchard',
        kind: model.provider,
        active: true,
      });
      expect((await saveModel()).status).toBe(200);
      expect((await (await http(controlPath, { token: owner.token })).json()).channelModel).toEqual(
        model,
      );
      const resend = {
        key: { remoteJid: address, id: 'resend' },
        message: { conversation: 'Send the same files again.' },
      };
      socket.ev.emit('messages.upsert', { messages: [resend, resend] });
      await expect.poll(() => linked.sent.at(-1)?.text, { timeout: 10000 }).toBe('Attached.');
      expect(modelUsed).toMatchObject(model);
      expect(linked.sent.slice(-4)).toEqual([
        expect.objectContaining({ address, ptt: true, audio: note }),
        { address, image: Buffer.from('garden'), mimetype: 'image/png' },
        { address, image: Buffer.from('photo'), mimetype: 'image/jpeg' },
        { address, text: 'Attached.' },
      ]);
      expect(await conversationFiles.list(fileScope, 0, 20)).toEqual(originals);
      expect((await patch(wa.id, { isOwner: true }, outsider.token)).status).toBe(404);
      expect((await patch(wa.id, { isOwner: true })).status).toBe(200);
      expect((await contact(whatsapp)).isOwner).toBe(true);
      expect((await contact(telegramChannel, '100')).isOwner).toBe(false);
      expect((await patch(wa.id, { status: 'blocked' })).status).toBe(200);
      expect((await contact(whatsapp)).isOwner).toBe(false);
      expect((await patch(pending.id, { linkTo: null })).status).toBe(200);
      expect((await contact(whatsapp)).personId).toBeNull();
      expect((await contact(telegramChannel, '100')).personId).toBeNull();
      const personalPath = `${base}/plugins/personal-whatsapp`;
      expect((await http(personalPath, { method: 'POST', token: outsider.token })).status).toBe(
        401,
      );
      const catalog = await service.store.list(scope);
      await service.personalWhatsApp.connect(scope);
      await expect.poll(() => linked.sockets.length, { timeout: 5000 }).toBe(3);
      const personal = linked.sockets[2];
      if (!personal) throw new Error('Missing personal socket');
      personal.user = { id: '15005550999@s.whatsapp.net' };
      // History sync can grow the linked device state beyond a single keyring envelope.
      personal.ev.emit('creds.update', { fixtureSyncState: 'x'.repeat(1_100_000) });
      personal.ev.emit('connection.update', { connection: 'open' });
      await expect
        .poll(() => service.personalWhatsApp.status(scope))
        .toMatchObject({ status: 'connected' });
      expect(await service.store.list(scope)).toEqual(catalog);
      expect(await database.db.select({ chunks: channelAuth.chunks }).from(channelAuth)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            chunks: {
              version: 2,
              parts: [expect.any(Object), expect.any(Object), expect.any(Object)],
            },
          }),
        ]),
      );
      expect(
        await service.personalTools({ tenantId: outsider.tenantId, agentId: agent.id }),
      ).toEqual([]);
      const attached: unknown[] = [];
      const capabilities = await service.personalTools(scope, undefined, {
        attach: (part) => attached.push(part),
        read: (fileId) => conversationFiles.read(fileScope, fileId),
      });
      const execute = async (name: string, input: unknown) => {
        const tool = capabilities.find((tool) => tool.spec.name === name);
        if (!tool) throw new Error('Missing WhatsApp capability');
        return tool.execute(input);
      };
      expect(await execute('list_personal_whatsapp', {})).toMatchObject({
        result: 'no_synced_history',
        connectionStatus: 'connected',
        filtersApplied: [],
      });
      const privateChat = '123456789012@lid';
      const seen = linked.sent.length;
      personal.ev.emit('messaging-history.set', {
        chats: [{ id: privateChat, unreadCount: 2, archived: false }],
        contacts: [],
        messages: [
          {
            key: { remoteJid: privateChat, id: 'personal-message' },
            messageTimestamp: 1797350000,
            message: { conversation: 'The garden opens at noon.' },
          },
          {
            key: { remoteJid: privateChat, id: 'personal-message-2' },
            messageTimestamp: 1797350000,
            pushName: '+1∙∙∙∙∙∙∙∙66',
            message: {
              extendedTextMessage: {
                text: 'Bring the seeds.',
                contextInfo: {
                  stanzaId: 'earlier',
                  quotedMessage: { conversation: 'Bring compost.' },
                },
              },
            },
          },
        ],
      });
      await expect
        .poll(() => execute('list_personal_whatsapp', {}))
        .toMatchObject({
          conversations: [{ chatId: privateChat }],
        });
      personal.ev.emit('messaging-history.set', {
        chats: [],
        messages: [],
        contacts: [{ id: '15005550666@s.whatsapp.net', name: 'Riley' }],
        lidPnMappings: [{ lid: privateChat, pn: '15005550666@s.whatsapp.net' }],
      });
      await expect
        .poll(() => execute('search_personal_whatsapp', { query: 'Riley' }))
        .toMatchObject({
          conversations: [{ chatId: privateChat }],
        });
      expect(await execute('list_personal_whatsapp', {})).toMatchObject({
        conversations: [{ chatId: privateChat, name: 'Riley' }],
      });
      const cursor = { at: new Date(1797350000 * 1000).toISOString(), id: 'personal-message-2' };
      await expect
        .poll(() => execute('read_personal_whatsapp', { chatId: privateChat, limit: 1 }))
        .toMatchObject({
          messages: [{ fromMe: false, text: 'Bring the seeds.' }],
          nextBefore: cursor,
        });
      expect(
        await execute('read_personal_whatsapp', { chatId: privateChat, before: cursor }),
      ).toMatchObject({
        messages: [{ fromMe: false, text: 'The garden opens at noon.' }],
        nextBefore: null,
      });
      expect(await execute('list_unread_personal_whatsapp', {})).toMatchObject({
        conversations: [{ chatId: privateChat, unread: true, unreadCount: 2, archived: false }],
      });
      expect(
        await execute('read_personal_whatsapp', { chatId: privateChat, unreadOnly: true }),
      ).toMatchObject({
        messages: [
          { text: 'The garden opens at noon.' },
          { text: 'Bring the seeds.', quote: { id: 'earlier', text: 'Bring compost.' } },
        ],
        unreadCount: 2,
      });
      expect(
        await execute('search_personal_whatsapp', {
          query: 'compost',
          kind: 'direct',
          since: new Date(1797349999 * 1000).toISOString(),
        }),
      ).toMatchObject({ conversations: [{ chatId: privateChat }] });
      expect(linked.chatChanges).toEqual([]);
      for (const [action, expected] of [
        ['mark_read', { unread: false, unreadCount: 0 }],
        ['mark_unread', { unread: true, unreadCount: null }],
        ['archive', { archived: true }],
        ['unarchive', { archived: false }],
      ] as const) {
        expect(
          await execute('manage_personal_whatsapp_chat', { chatId: privateChat, action }),
        ).toMatchObject({ submitted: true });
        expect(await execute('list_personal_whatsapp', {})).toMatchObject({
          conversations: [{ chatId: privateChat, ...expected }],
        });
      }
      expect(linked.chatChanges).toEqual([
        expect.objectContaining({
          address: privateChat,
          action: expect.objectContaining({ markRead: true }),
        }),
        expect.objectContaining({
          address: privateChat,
          action: expect.objectContaining({ markRead: false }),
        }),
        expect.objectContaining({
          address: privateChat,
          action: expect.objectContaining({ archive: true }),
        }),
        expect.objectContaining({
          address: privateChat,
          action: expect.objectContaining({ archive: false }),
        }),
      ]);
      personal.ev.emit('chats.update', [{ id: privateChat, unreadCount: 0 }]);
      await expect
        .poll(() => execute('list_personal_whatsapp', {}))
        .toMatchObject({
          conversations: [{ chatId: privateChat, unread: false, unreadCount: 0 }],
        });
      personal.ev.emit('chats.update', [{ id: privateChat, unreadCount: 1, messages: [{}] }]);
      await expect
        .poll(() => execute('list_unread_personal_whatsapp', {}))
        .toMatchObject({
          conversations: [{ chatId: privateChat, unread: true, unreadCount: 1 }],
        });
      personal.ev.emit('messages.upsert', {
        messages: [
          {
            key: { remoteJid: privateChat, id: 'personal-photo' },
            messageTimestamp: 1797350002,
            message: { imageMessage: attachment('photo', 'image/jpeg') },
          },
          {
            key: { remoteJid: privateChat, id: 'personal-audio' },
            messageTimestamp: 1797350003,
            message: { audioMessage: attachment('voice', 'audio/ogg') },
          },
        ],
      });
      await expect
        .poll(() =>
          execute('read_personal_whatsapp_media', {
            chatId: privateChat,
            messageId: 'personal-photo',
          }),
        )
        .toMatchObject({ attached: true, kind: 'image' });
      expect(attached).toEqual([
        expect.objectContaining({ type: 'image', data: Buffer.from('photo').toString('base64') }),
      ]);
      await expect
        .poll(() =>
          execute('read_personal_whatsapp_media', {
            chatId: privateChat,
            messageId: 'personal-audio',
          }),
        )
        .toMatchObject({ kind: 'audio', transcript: expect.any(String) });
      expect(linked.sent).toHaveLength(seen);
      expect(
        await execute('send_personal_whatsapp_file', { chatId: privateChat, fileId: picture.id }),
      ).toMatchObject({ submitted: true });
      expect(linked.sent.at(-1)).toMatchObject({
        address: privateChat,
        image: Buffer.from('garden'),
      });
      expect(
        await execute('send_personal_whatsapp', { chatId: privateChat, text: 'See you at noon.' }),
      ).toMatchObject({ submitted: true });
      expect(linked.sent.at(-1)).toEqual({ address: privateChat, text: 'See you at noon.' });
      expect(await execute('search_personal_whatsapp', { kind: 'group' })).toMatchObject({
        result: 'no_matching_conversations',
        filtersApplied: ['kind'],
      });
      expect(
        await execute('list_personal_whatsapp', { since: '2027-01-01T00:00:00Z', kind: 'group' }),
      ).toMatchObject({
        conversations: [{ chatId: privateChat }],
        filtersApplied: [],
      });
      expect(
        await execute('search_personal_whatsapp', {
          query: 'compost',
          since: null,
          until: null,
          chatId: null,
          kind: null,
          archived: null,
          unreadOnly: null,
        }),
      ).toMatchObject({
        conversations: [{ chatId: privateChat }],
        filtersApplied: ['query'],
      });
      const chatWithoutMessages = '120363000000001@g.us';
      personal.ev.emit('messaging-history.set', {
        chats: [{ id: chatWithoutMessages, name: 'Garden club' }],
        contacts: [],
        messages: [],
      });
      await expect
        .poll(() => execute('search_personal_whatsapp', { kind: 'group' }))
        .toMatchObject({
          conversations: [{ chatId: chatWithoutMessages, name: 'Garden club', unread: null }],
          recentMessagesSearched: 0,
        });
      const socketsBeforeRestart = linked.sockets.length;
      await service.stop();
      service.start();
      await expect
        .poll(
          () =>
            linked.sockets.slice(socketsBeforeRestart).find((socket) => socket.restoredFixture)
              ?.restoredFixture?.length,
          { timeout: 5000 },
        )
        .toBe(1_100_000);
      await service.personalWhatsApp.disconnect(scope);
      expect(await service.personalTools(scope)).toEqual([]);
      expect(await execute('read_personal_whatsapp', { chatId: privateChat })).toHaveProperty(
        'error',
      );
      expect((await http(pairingPath, { method: 'DELETE', token: owner.token })).status).toBe(200);
      expect(
        await database.db.select().from(channelAuth).where(eq(channelAuth.channelId, whatsapp.id)),
      ).toEqual([]);
    } finally {
      await server.stop('SIGTERM');
      await service.stop();
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  embeddedDatabaseTimeout,
);
