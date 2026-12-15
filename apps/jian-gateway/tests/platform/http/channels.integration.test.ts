import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import type { Channel, Contact } from '../../../src/core/channels/channel.js';
import {
  type CommunicationRunner,
  communicationKey,
} from '../../../src/core/communications/runner.js';
import { ProvisionTenant } from '../../../src/core/tenancy/provision-tenant.js';
import { ResolveTenant } from '../../../src/core/tenancy/resolve-tenant.js';
import { ChannelService } from '../../../src/platform/channels/channel-service.js';
import { WebChannelTransports } from '../../../src/platform/channels/web-transports.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import { PostgresAgentRepository } from '../../../src/platform/database/postgres-agent-repository.js';
import { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { PostgresLlmConversationRepository } from '../../../src/platform/database/postgres-llm-conversation-repository.js';
import { PostgresTenantRepository } from '../../../src/platform/database/postgres-tenant-repository.js';
import { channelAuth, channelConnections, secrets } from '../../../src/platform/database/schema.js';
import { ChannelsController } from '../../../src/platform/http/controllers/channels-controller.js';
import { OpenAiChannelController } from '../../../src/platform/http/controllers/openai-channel-controller.js';
import { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';
import { JianLogger } from '../../../src/platform/logging/jian-logger.js';
import { MasterKeyring } from '../../../src/platform/security/master-keyring.js';
import { JianTenantTokenCodec } from '../../../src/platform/tenancy/jian-tenant-token-codec.js';
import { embeddedDatabaseTimeout, reservePort } from './helpers.js';

type LinkedSocket = {
  ev: EventEmitter;
  user?: { id: string };
  end: () => void;
  logout: () => Promise<void>;
  sendMessage: (address: string, content: { text: string }) => Promise<{ key: { id: string } }>;
};
const linked = vi.hoisted(() => ({
  sockets: [] as LinkedSocket[],
  sent: [] as { address: string; text: string }[],
}));
vi.mock('baileys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('baileys')>()),
  default: () => {
    const socket: LinkedSocket = {
      ev: new EventEmitter(),
      end: () => {},
      logout: async () => {},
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
    const runs: string[] = [];
    const runner: CommunicationRunner = async (request) => {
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
    const email: unknown[] = [];
    const transport = new WebChannelTransports(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (path.endsWith('/getMe'))
        return Response.json({ ok: true, result: { id: 12345, username: 'garden_bot' } });
      if (path.endsWith('/setWebhook')) {
        hookSecret = payload.secret_token;
        expect(payload.url).toMatch(/^https:\/\/gateway.example\/hooks\/telegram\//);
        return Response.json({ ok: true, result: true });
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
      transport,
    );
    const server = new JianHttpServer({
      config,
      controllers: [new ChannelsController(service), new OpenAiChannelController(service)],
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
      expect(runs).toEqual([]);
      expect((await patch(pending.id, { status: 'approved' }, outsider.token)).status).toBe(404);
      expect((await patch(pending.id, { status: 'approved' })).status).toBe(200);
      await expect
        .poll(() => telegram, { timeout: 5000 })
        .toEqual([{ chat_id: '100', text: 'Received: Bring two pots.' }]);
      expect(runs).toEqual(['Bring two pots.']);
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
      const socket = linked.sockets[0];
      if (!socket) throw new Error('The linked device did not open.');
      socket.ev.emit('connection.update', { qr: 'synthetic-pairing-value' });
      const pairing = () =>
        http(pairingPath, { token: owner.token }).then((response) => response.json());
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
      expect((await patch((await contact(whatsapp)).id, { status: 'approved' })).status).toBe(200);
      await expect
        .poll(() => linked.sent, { timeout: 5000 })
        .toEqual([
          { address: '15005550101@s.whatsapp.net', text: 'Received: Open the side vent.' },
        ]);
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
