import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InlineMedia, ReactionDelivery } from '@jian/contracts';
import { modelDefaultsInputSchema } from '@jian/contracts';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime.js';
import { createApp } from '../src/app.js';
import type { IncomingMessage } from '../src/channels/channel.js';
import { ChannelRegistry } from '../src/channels/registry.js';
import { Channels } from '../src/channels/service.js';
import { WhatsAppChannel } from '../src/channels/whatsapp/adapter.js';
import { WhatsAppConnections } from '../src/channels/whatsapp/connections.js';
import type {
  DeviceCallbacks,
  DeviceFactory,
  DeviceSessionStore,
} from '../src/channels/whatsapp/types.js';
import { Media } from '../src/media/service.js';
import { writeModelDefaults } from '../src/providers/repository.js';
import { SecretBox } from '../src/security/crypto.js';
import { channelInbox } from '../src/storage/schema.js';
import { pendingWrite, writer } from './helpers/approval-model.js';
import { authRow, connectionRow, pendingInbox } from './helpers/rows.js';
import { testServices } from './helpers/services.js';

const actorId = '5511999999999@c.us';
const token = 'synthetic-whatsapp-admin-token-32-characters';
const admin = { authorization: `Bearer ${token}` };
const message: IncomingMessage = {
  actorId,
  chatId: actorId,
  text: 'Hello',
  requestKey: 'wa-message-one',
  scope: 'direct',
  mentions: [],
};

async function setup(send?: (chatId: string, text: string) => Promise<string>) {
  let now = Date.now();
  const services = await testServices();
  const store = services.store;
  const box = new SecretBox({ activeKeyId: 'v1', keys: { v1: randomBytes(32) } });
  const directory = new Map<string, string>();
  const devices: Array<{ callbacks: DeviceCallbacks; store: DeviceSessionStore }> = [];
  const sent: Array<{ chatId: string; text: string; media?: InlineMedia }> = [];
  const reactions: Array<{ chatId: string; reaction: ReactionDelivery }> = [];

  const factory: DeviceFactory = async (_id, sessionStore, callbacks) => {
    devices.push({ callbacks, store: sessionStore });

    return {
      names: { get: (id) => directory.get(id), changed: directory },
      start: async () => {},
      react: async (chatId, reaction) => {
        reactions.push({ chatId, reaction });
      },
      send: async (chatId, text, _signal, media) => {
        sent.push({ chatId, text, ...(media ? { media } : {}) });
        return send ? send(chatId, text) : `wa-sent-${sent.length}`;
      },
      typing: async () => {},
      stop: async () => {},
    };
  };

  const connection = () => new WhatsAppConnections(store, box, factory, () => now);
  const whatsapp = connection();
  const registry = new ChannelRegistry([new WhatsAppChannel(whatsapp)]);
  const channels = new Channels(services, fetch, registry);
  const receive = (id: string, input: typeof message, generation: number) =>
    channels.receiveLinked(id, input, generation);
  const profile = await services.profiles.createProfile({
    name: 'WhatsApp',
    model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  });
  const binding = await channels.connect(profile.id, { type: 'whatsapp' });
  const app = createApp({ ...services, channels, whatsapp, token, logger: false });
  const base = `/v1/profiles/${profile.id}/channels/${binding.id}`;

  return {
    services,
    store,
    devices,
    directory,
    sent,
    reactions,
    whatsapp,
    channels,
    receive,
    profile,
    binding,
    app,
    base,
    connection,
    approve: async (sender = actorId) => {
      const contact = (await channels.contacts(profile.id)).find((item) => item.actorId === sender);

      if (!contact) throw new Error('Contact request missing');

      return channels.approveContact(profile.id, contact.id);
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('WhatsApp linked device', () => {
  it('accepts an authenticated Owner assignment and runs the action once after the WhatsApp reply', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'jian-chat-owner-')));
    vi.stubEnv('JIAN_WORKSPACES', root);
    const f = await setup();
    const id = f.profile.id;
    try {
      await f.whatsapp.connect(id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const device = f.devices[0]?.callbacks;
      if (!device) throw new Error('Missing device');
      await device.ready('5511888888888@c.us');
      await device.message({ ...message, text: 'Write the notes' });
      await f.whatsapp.tick(f.receive);
      const [pending] = await f.channels.contacts(id);
      if (!pending) throw new Error('Missing contact');
      const url = `/v1/profiles/${id}/contacts/${pending.id}`;
      const mark = (headers: Record<string, string>) =>
        f.app.inject({ method: 'PATCH', url, headers, payload: { isOwner: true } });
      expect((await mark({})).statusCode).toBe(401);
      expect((await mark(admin)).statusCode).toBe(400);
      await f.approve();
      expect((await mark(admin)).json()).toMatchObject({ id: pending.id, isOwner: true });
      const [run] = await f.services.runs.activities(id);
      if (!run) throw new Error('Missing run');
      const file = join(root, id, 'notes.txt');
      const runtime = new AgentRuntime(f.services, () => writer(file, []));
      await pendingWrite(f.services, id, run.id, file);
      await f.channels.dispatch();
      expect(f.sent.map((s) => s.text).join(' ')).toContain('Write the file');
      expect(existsSync(file)).toBe(false);
      for (let i = 0; i < 2; i++) {
        await device.message({ ...message, requestKey: 'same-answer', text: 'yes' });
        await f.whatsapp.tick(f.receive);
      }
      const resumes = (await f.services.runs.activities(id)).filter(
        (r) => r.continuationOf === run.id,
      );
      expect(resumes).toHaveLength(1);
      if (!resumes[0]) throw new Error('Missing continuation');
      await runtime.execute(id, resumes[0].id);
      expect(readFileSync(file, 'utf8')).toBe('hello');
      await f.channels.dispatch();
      expect(f.sent.at(-1)).toMatchObject({ chatId: actorId, text: 'Done.' });
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fills missing WhatsApp names on pending and existing chats without replacing owner edits', async () => {
    const f = await setup();
    try {
      const id = f.profile.id;
      await f.whatsapp.connect(id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const callbacks = f.devices[0]?.callbacks;
      if (!callbacks) throw new Error('Device missing');
      await callbacks.ready('5511888888888@c.us');
      const send = async (requestKey: string, displayName?: string) => {
        await callbacks.message({
          ...message,
          requestKey,
          ...(displayName ? { displayName } : {}),
        });
        await f.whatsapp.tick(f.receive);
      };
      await send('unknown');
      await send('named', 'Robin West');
      const [pending] = await f.channels.contacts(id);
      if (!pending) throw new Error('Contact missing');
      expect(pending).toMatchObject({
        displayName: 'Robin West',
        status: 'pending',
        message: 'Hello\n\nHello',
      });
      await f.approve();
      await f.channels.updateContact(id, pending.id, { displayName: 'Robin at Harbor' });
      await send('new-profile', 'Robin W.');
      f.directory.set(actorId, 'Other name');
      const other = '5511000000001@c.us';
      await f.channels.update(id, f.binding.id, { allowAllContacts: true });
      await callbacks.message({
        ...message,
        requestKey: 'existing',
        actorId: other,
        chatId: other,
      });
      await f.whatsapp.tick(f.receive);
      f.directory.set(other, 'Avery North');
      f.directory.set('5511000000022@c.us', 'Not a chat');
      await f.whatsapp.tick(f.receive);
      const contacts = await f.channels.contacts(id);
      expect(contacts).toHaveLength(2);
      for (const [sender, name] of [
        [actorId, 'Robin at Harbor'],
        [other, 'Avery North'],
      ]) {
        const contact = contacts.find((c) => c.actorId === sender);
        expect(contact?.displayName).toBe(name);
        if (!contact?.sessionId) throw new Error('Missing conversation');
        expect((await f.services.sessions.session(id, contact.sessionId)).title).toBe(
          `WhatsApp · ${name}`,
        );
      }
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('keeps the linked device and auth while discarding inbox work before and during a pause', async () => {
    const f = await setup();
    try {
      await f.channels.update(f.profile.id, f.binding.id, { allowAllContacts: true });
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const device = f.devices[0];
      if (!device) throw new Error('Device missing');
      await device.callbacks.ready('5511888888888@c.us');
      const archive = Buffer.from('synthetic-linked-session');
      await device.store.save(archive);
      const connection = await connectionRow(f.store, f.binding.id);
      const auth = await authRow(f.store, f.binding.id);

      await device.callbacks.message({ ...message, requestKey: 'before-pause' });
      expect(await pendingInbox(f.store)).toHaveLength(1);
      await f.channels.update(f.profile.id, f.binding.id, { enabled: false });
      expect(await pendingInbox(f.store)).toHaveLength(0);
      await device.callbacks.message({ ...message, requestKey: 'during-pause' });
      await f.whatsapp.tick(f.receive);
      expect(await pendingInbox(f.store)).toHaveLength(0);
      expect(await f.channels.contacts(f.profile.id)).toHaveLength(0);
      expect(await f.services.runs.activities(f.profile.id)).toHaveLength(0);

      await f.channels.update(f.profile.id, f.binding.id, { enabled: true });
      // Duplicate callbacks must not resurrect discarded work after the owner resumes.
      await device.callbacks.message({ ...message, requestKey: 'before-pause' });
      await device.callbacks.message({ ...message, requestKey: 'during-pause' });
      await f.whatsapp.tick(f.receive);
      await f.channels.dispatch();
      expect(await pendingInbox(f.store)).toHaveLength(0);
      expect(await f.channels.contacts(f.profile.id)).toHaveLength(0);
      expect(await f.services.runs.activities(f.profile.id)).toHaveLength(0);
      expect(f.sent).toHaveLength(0);
      const discarded = await f.store.db
        .select()
        .from(channelInbox)
        .where(eq(channelInbox.channelId, f.binding.id));
      expect(discarded).toHaveLength(2);
      for (const row of discarded) {
        expect(row.status).toBe('discarded');
        expect((row.message as { text?: string }).text ?? '').toBe('');
        expect(row.message).not.toHaveProperty('media');
      }
      expect(f.devices).toHaveLength(1);
      expect(await connectionRow(f.store, f.binding.id)).toMatchObject({
        desired: connection?.desired,
        generation: connection?.generation,
        status: 'connected',
      });
      expect(await authRow(f.store, f.binding.id)).toEqual(auth);
      expect(await device.store.load()).toEqual(archive);

      await device.callbacks.message({
        ...message,
        requestKey: 'fresh-after-resume',
        text: 'Fresh',
      });
      await f.whatsapp.tick(f.receive);
      const [fresh] = await f.services.runs.activities(f.profile.id);
      expect(fresh).toMatchObject({ input: 'Fresh', status: 'queued' });
      expect(await f.services.runs.activities(f.profile.id)).toHaveLength(1);
    } finally {
      await f.channels.stop();
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('persists the owner-only allow-all setting and validates its boundary', async () => {
    const f = await setup();
    const patch = (
      payload: Record<string, unknown>,
      headers: Record<string, string> = admin,
      url = f.base,
    ) => f.app.inject({ method: 'PATCH', url, headers, payload });

    try {
      expect(f.binding.allowAllContacts).toBe(false);
      expect((await patch({ allowAllContacts: true }, {})).statusCode).toBe(401);
      expect(
        (await patch({ allowAllContacts: true }, { authorization: 'Bearer contact-token' }))
          .statusCode,
      ).toBe(401);
      for (const payload of [
        {},
        { allowAllContacts: 'true' },
        { allowAllContacts: true, owner: true },
      ]) {
        expect((await patch(payload)).statusCode).toBe(400);
      }
      const other = await f.services.profiles.createProfile({
        name: 'Other',
      });
      expect(
        (
          await patch(
            { allowAllContacts: true },
            admin,
            `/v1/profiles/${other.id}/channels/${f.binding.id}`,
          )
        ).statusCode,
      ).toBe(404);

      const updated = await patch({ allowAllContacts: true });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({ id: f.binding.id, allowAllContacts: true });
      expect(updated.body).not.toContain('tokenHash');
      // A fresh service reads durable state, not an in-memory setting on the patched instance.
      const restored = new Channels(
        f.services,
        fetch,
        new ChannelRegistry([new WhatsAppChannel(f.whatsapp)]),
      );
      expect((await restored.list(f.profile.id))[0]?.allowAllContacts).toBe(true);
      expect((await patch({ allowAllContacts: false })).json().allowAllContacts).toBe(false);
      await f.channels.revoke(f.profile.id, f.binding.id);
      expect((await patch({ allowAllContacts: true })).statusCode).toBe(409);
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('allows new private contacts without granting owner rights, but keeps blocks and groups manual', async () => {
    const f = await setup();
    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const callbacks = f.devices[0]?.callbacks;
      if (!callbacks) throw new Error('Device missing');
      await callbacks.ready('5511888888888@c.us');
      await callbacks.message(message);
      await f.whatsapp.tick(f.receive);
      const [blocked] = await f.channels.contacts(f.profile.id);
      if (!blocked) throw new Error('Contact missing');
      expect(blocked.status).toBe('pending');
      expect(await f.services.runs.activities(f.profile.id)).toHaveLength(0);
      await f.channels.blockContact(f.profile.id, blocked.id);
      await f.channels.update(f.profile.id, f.binding.id, { allowAllContacts: true });

      f.directory.set(actorId, 'Blocked name');
      await callbacks.message({ ...message, requestKey: 'blocked-again' });
      const newcomer = '5511000000000@c.us';
      const incoming = {
        ...message,
        actorId: newcomer,
        chatId: newcomer,
        text: '/example',
        requestKey: 'new-private',
      };
      await callbacks.message(incoming);
      await callbacks.message(incoming);
      await callbacks.message({
        ...message,
        scope: 'group',
        chatId: 'room@g.us',
        requestKey: 'new-room',
      });
      await f.whatsapp.tick(f.receive);
      const contacts = await f.channels.contacts(f.profile.id);
      expect(contacts.find((c) => c.id === blocked.id)?.status).toBe('blocked');
      expect(contacts.find((c) => c.id === blocked.id)?.displayName).toBeUndefined();
      expect(contacts.find((c) => c.scope === 'group')).toMatchObject({ status: 'pending' });
      expect(contacts.find((c) => c.scope === 'group')?.sessionId).toBeUndefined();
      const approved = contacts.find((c) => c.actorId === newcomer);
      expect(approved).toMatchObject({ status: 'approved' });
      expect(approved?.message).toBeUndefined();
      if (!approved?.sessionId) throw new Error('Approved session missing');
      expect(await f.services.sessions.session(f.profile.id, approved.sessionId)).toMatchObject({
        channel: 'whatsapp',
        scope: 'direct',
      });
      const runs = await f.services.runs.activities(f.profile.id);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ sessionId: approved.sessionId, input: '/example' });
      expect(
        (await f.channels.deliveries(f.profile.id)).filter(
          (d) => d.chatId === newcomer && d.notice,
        ),
      ).toHaveLength(0);

      await f.channels.update(f.profile.id, f.binding.id, { allowAllContacts: false });
      await callbacks.message({
        ...message,
        actorId: 'later@c.us',
        chatId: 'later@c.us',
        requestKey: 'after-disable',
      });
      await f.whatsapp.tick(f.receive);
      expect(
        (await f.channels.contacts(f.profile.id)).find((c) => c.actorId === 'later@c.us')?.status,
      ).toBe('pending');
      expect(await f.services.runs.activities(f.profile.id)).toHaveLength(1);
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('restricts linking and short-lived QR codes to the host token without exposing secrets in status', async () => {
    const f = await setup();

    try {
      const restricted = { authorization: `Bearer ${token}-wrong` };
      expect(
        (await f.app.inject({ method: 'POST', url: `${f.base}/connect`, headers: restricted }))
          .statusCode,
      ).toBe(401);
      expect(
        (await f.app.inject({ method: 'POST', url: `${f.base}/connect`, headers: admin }))
          .statusCode,
      ).toBe(202);

      await f.whatsapp.tick(f.receive);
      await f.devices[0]?.callbacks.qr('synthetic-sensitive-qr');

      expect(JSON.stringify(await connectionRow(f.store, f.binding.id))).not.toContain(
        'synthetic-sensitive-qr',
      );
      const qr = await f.app.inject({ url: `${f.base}/qr`, headers: admin });
      expect(qr.statusCode).toBe(200);
      expect(qr.headers['cache-control']).toBe('no-store');
      expect(qr.json().qr).toBe('synthetic-sensitive-qr');
      expect((await f.app.inject({ url: `${f.base}/qr`, headers: restricted })).statusCode).toBe(
        401,
      );

      const status = await f.app.inject({ url: `${f.base}/connection`, headers: admin });
      expect(status.json().status).toBe('qr');
      expect(status.body).not.toContain('synthetic-sensitive-qr');
      expect(status.body).not.toContain('ciphertext');

      f.advance(46_000);
      expect((await f.app.inject({ url: `${f.base}/qr`, headers: admin })).statusCode).toBe(409);
      await expect(
        f.whatsapp.status(randomBytes(16).toString('hex'), f.binding.id),
      ).rejects.toThrow('Channel not found');
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('keeps the Owner and conversation when pairing WhatsApp again', async () => {
    const f = await setup();
    const id = f.profile.id;
    const pair = async (requestKey: string) => {
      await f.whatsapp.connect(id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const device = f.devices.at(-1)?.callbacks;
      if (!device) throw new Error('Missing device');
      await device.ready('5511888888888@c.us');
      await device.message({ ...message, requestKey, text: requestKey });
      await f.whatsapp.tick(f.receive);
    };
    try {
      await pair('before');
      const contact = await f.approve();
      if (!contact.sessionId) throw new Error('Missing session');
      await f.channels.updateContact(id, contact.id, { isOwner: true });
      const response = await f.app.inject({
        method: 'POST',
        url: `${f.base}/disconnect`,
        headers: admin,
      });
      expect(response.json()).toMatchObject({ status: 'disconnected' });
      await pair('after');
      expect(await f.channels.contacts(id)).toMatchObject([
        {
          id: contact.id,
          sessionId: contact.sessionId,
          isOwner: true,
          status: 'approved',
        },
      ]);
      const history = await f.services.sessions.messages(id, contact.sessionId);
      expect(history.map((row) => row.content)).toEqual(
        expect.arrayContaining(['before', 'after']),
      );
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('persists encrypted device sessions across workers and fences late saves after disconnect', async () => {
    const f = await setup();
    const replacement = f.connection();

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const original = f.devices[0];
      if (!original) throw new Error('Device missing');
      const archive = Buffer.from('synthetic-device-secret:'.repeat(30_000));
      await original.store.save(archive);
      expect(JSON.stringify(await authRow(f.store, f.binding.id))).not.toContain(
        'synthetic-device-secret',
      );

      await f.whatsapp.stop();
      await replacement.tick(f.receive);
      const restored = f.devices[1];
      if (!restored) throw new Error('Restored device missing');
      expect(await restored.store.load()).toEqual(archive);
      await expect(original.store.save(Buffer.from('stale'))).rejects.toThrow(
        'Device ownership expired',
      );

      await replacement.disconnect(f.profile.id, f.binding.id);
      await expect(restored.store.save(archive)).rejects.toThrow('Device ownership expired');
      await expect(restored.callbacks.qr('late-qr')).rejects.toThrow('Device ownership expired');
      expect((await authRow(f.store, f.binding.id))?.chunks).toEqual([]);
      expect((await replacement.status(f.profile.id, f.binding.id)).status).toBe('disconnected');

      await replacement.connect(f.profile.id, f.binding.id);
      await replacement.tick(f.receive);
      const latest = f.devices.at(-1);
      if (!latest) throw new Error('Device missing');
      await latest.store.save(archive);
      await f.channels.revoke(f.profile.id, f.binding.id);
      await expect(latest.store.save(archive)).rejects.toThrow('Device ownership expired');
      expect((await authRow(f.store, f.binding.id))?.chunks).toEqual([]);
    } finally {
      await replacement.stop();
      await f.app.close();
    }
  });

  it('reopens the same unique channel contact after its conversation is deleted', async () => {
    const f = await setup();

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const callbacks = f.devices[0]?.callbacks;
      if (!callbacks) throw new Error('Device missing');
      await callbacks.ready('5511888888888@c.us');
      await callbacks.message(message);
      await f.whatsapp.tick(f.receive);
      const contact = await f.approve();
      const previousSessionId = contact.sessionId;
      if (!previousSessionId) throw new Error('Approved session missing');
      const [run] = await f.services.runs.activities(f.profile.id);
      if (!run) throw new Error('Contact run missing');
      await f.services.lifecycle.claim(run.id, f.profile.id, 'worker');
      await f.services.lifecycle.finish(f.profile.id, run.id, 'worker', 'completed', 'Done.');

      await f.services.sessions.deleteSession(f.profile.id, previousSessionId);
      expect(
        (await f.channels.contacts(f.profile.id)).find((item) => item.id === contact.id)?.sessionId,
      ).toBeUndefined();

      await callbacks.message({
        ...message,
        text: 'After deletion',
        requestKey: 'wa-after-delete',
      });
      await f.whatsapp.tick(f.receive);
      const reopened = (await f.channels.contacts(f.profile.id)).find(
        (item) => item.id === contact.id,
      );
      expect(reopened?.sessionId).toBeDefined();
      expect(reopened?.sessionId).not.toBe(previousSessionId);
      expect(await f.services.sessions.sessions(f.profile.id)).toHaveLength(1);
    } finally {
      await f.app.close();
    }
  });

  it('turns an approved contact into its own session and sends each result once', async () => {
    const f = await setup();
    const stranger = '5511000000000@c.us';

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      const callbacks = f.devices[0]?.callbacks;
      if (!callbacks) throw new Error('Device missing');
      await callbacks.ready('5511888888888@c.us');
      await callbacks.message({
        ...message,
        actorId: stranger,
        chatId: stranger,
        requestKey: 'wa-stranger',
      });
      await callbacks.message(message);
      await callbacks.message(message);
      await callbacks.message({ ...message, text: 'Next', requestKey: 'wa-message-two' });
      await f.whatsapp.tick(f.receive);

      // Nobody is known yet: two senders, two requests, and no session or run in the profile.
      expect(await f.channels.contacts(f.profile.id)).toHaveLength(2);
      expect(await f.services.sessions.sessions(f.profile.id)).toEqual([]);
      expect(await f.services.runs.activities(f.profile.id)).toEqual([]);

      const contact = await f.approve();
      const [first] = await f.services.runs.activities(f.profile.id);
      if (!first) throw new Error('Run missing');
      expect(first.sessionId).toBe(contact.sessionId);
      expect(first.input).toBe('Hello\n\nNext');
      expect((await f.services.sessions.sessions(f.profile.id))[0]?.title).toContain(actorId);

      await f.services.lifecycle.claim(first.id, f.profile.id, 'worker');
      await f.services.lifecycle.finish(
        f.profile.id,
        first.id,
        'worker',
        'completed',
        'First answer',
      );
      await Promise.all([f.channels.dispatch(), f.channels.dispatch()]);

      expect(f.sent.filter((item) => item.text === 'First answer')).toEqual([
        { chatId: actorId, text: 'First answer' },
      ]);
      expect(f.sent.filter((item) => item.chatId === stranger)).toHaveLength(1);
      expect(
        (await f.channels.deliveries(f.profile.id)).find((item) => item.runId === first.id)
          ?.remoteMessageIds,
      ).toHaveLength(1);

      await callbacks.message({ ...message, text: 'Later', requestKey: 'wa-message-three' });
      await f.whatsapp.tick(f.receive);
      expect(await pendingInbox(f.store)).toHaveLength(0);
      const [second] = await f.services.runs.activities(f.profile.id);
      if (!second) throw new Error('Second run missing');
      expect(second.input).toBe('Later');

      await f.whatsapp.disconnect(f.profile.id, f.binding.id);
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      await f.devices.at(-1)?.callbacks.ready('different-account');
      await f.services.lifecycle.claim(second.id, f.profile.id, 'worker');
      await f.services.lifecycle.finish(
        f.profile.id,
        second.id,
        'worker',
        'completed',
        'Old account reply',
      );
      await f.channels.dispatch();
      expect(f.sent.some((item) => item.text === 'Old account reply')).toBe(false);
      expect(
        (await f.channels.deliveries(f.profile.id)).find((item) => item.runId === second.id)
          ?.status,
      ).toBe('failed');

      await expect(
        f.channels.receive(f.binding.id, {
          type: 'whatsapp',
          headers: { 'x-jian-channel-token': f.binding.webhookToken },
          payload: message,
        }),
      ).rejects.toThrow('does not accept webhooks');
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('allows only the current worker to send after an expired connection lease is claimed', async () => {
    const f = await setup();
    const other = f.connection();

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      await f.devices[0]?.callbacks.ready('account');
      await other.tick(f.receive);
      expect(await other.canSend(f.binding.id)).toBe(false);
      expect(await f.whatsapp.canSend(f.binding.id)).toBe(true);

      f.advance(31_000);
      await other.tick(f.receive);
      expect(await f.whatsapp.canSend(f.binding.id)).toBe(false);
      expect(await other.canSend(f.binding.id)).toBe(false);
      await f.devices[1]?.callbacks.ready('account');
      expect(await other.canSend(f.binding.id)).toBe(true);
      await expect(f.devices[0]?.callbacks.message(message)).rejects.toThrow(
        'Device ownership expired',
      );
    } finally {
      await f.whatsapp.stop();
      await other.stop();
      await f.app.close();
    }
  });

  it('does not replay an uncertain outbound WhatsApp message', async () => {
    const f = await setup(async () => {
      throw new Error('Remote write succeeded but confirmation was lost');
    });

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      await f.devices[0]?.callbacks.ready('account');
      await f.devices[0]?.callbacks.message(message);
      await f.whatsapp.tick(f.receive);
      await f.approve();
      const [run] = await f.services.runs.activities(f.profile.id);
      if (!run) throw new Error('Run missing');
      await f.services.lifecycle.claim(run.id, f.profile.id, 'worker');
      await f.services.lifecycle.finish(f.profile.id, run.id, 'worker', 'completed', 'Answer');
      await f.channels.dispatch();
      await f.channels.dispatch();

      expect(f.sent.filter((item) => item.text === 'Answer')).toHaveLength(1);
      expect(
        (await f.channels.deliveries(f.profile.id)).find((item) => item.runId === run.id)?.status,
      ).toBe('unknown');
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('does not resend commentary that the final answer restates', async () => {
    const f = await setup();

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      await f.devices[0]?.callbacks.ready('account');
      await f.devices[0]?.callbacks.message(message);
      await f.whatsapp.tick(f.receive);
      await f.approve();
      const [run] = await f.services.runs.activities(f.profile.id);
      if (!run) throw new Error('Run missing');

      await f.services.lifecycle.claim(run.id, f.profile.id, 'worker');
      await f.services.lifecycle.say(f.profile.id, run.id, 'worker', 'Opening the board now.');
      await Promise.all([f.channels.dispatch(), f.channels.dispatch()]);

      // Final restates the flushed line, then adds the answer — WhatsApp must not get the
      // opening twice (once as commentary, once as the first bubble of the joined final).
      await f.services.lifecycle.finish(
        f.profile.id,
        run.id,
        'worker',
        'completed',
        'Opening the board now.\n\nTwelve open.',
      );
      await f.channels.dispatch();
      await f.channels.dispatch();

      expect(
        f.sent.map((item) => item.text).filter((text) => !text.includes('does not know you yet')),
      ).toEqual(['Opening the board now.', 'Twelve open.']);
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('skips a final WhatsApp send when a trailing blank line already flushed it', async () => {
    const f = await setup();

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      await f.devices[0]?.callbacks.ready('account');
      await f.devices[0]?.callbacks.message(message);
      await f.whatsapp.tick(f.receive);
      await f.approve();
      const [run] = await f.services.runs.activities(f.profile.id);
      if (!run) throw new Error('Run missing');

      await f.services.lifecycle.claim(run.id, f.profile.id, 'worker');
      await f.services.lifecycle.say(f.profile.id, run.id, 'worker', 'Done on the remote.');
      await f.services.lifecycle.finish(
        f.profile.id,
        run.id,
        'worker',
        'completed',
        'Done on the remote.',
      );
      await f.channels.dispatch();
      await f.channels.dispatch();

      expect(f.sent.filter((item) => item.text === 'Done on the remote.')).toHaveLength(1);
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });

  it('queues only one delivery row when deliverRun races for the same run', async () => {
    const f = await setup();

    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      await f.devices[0]?.callbacks.ready('account');
      await f.devices[0]?.callbacks.message(message);
      await f.whatsapp.tick(f.receive);
      const contact = await f.approve();
      const [run] = await f.services.runs.activities(f.profile.id);
      if (!run || !contact.sessionId) throw new Error('Run missing');

      // Ingress already inserted one row keyed by the run; a late deliverRun must not add another.
      await Promise.all([
        f.channels.deliverRun(f.profile.id, contact.sessionId, run.id),
        f.channels.deliverRun(f.profile.id, contact.sessionId, run.id),
      ]);

      expect(
        (await f.channels.deliveries(f.profile.id)).filter((item) => item.runId === run.id),
      ).toHaveLength(1);
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  });
});

describe('the WhatsApp inbox', () => {
  async function linked() {
    const f = await setup();
    await f.channels.update(f.profile.id, f.binding.id, { allowAllContacts: true });
    await f.whatsapp.connect(f.profile.id, f.binding.id);
    await f.whatsapp.tick(f.receive);
    const device = f.devices[0];
    if (!device) throw new Error('Device missing');
    await device.callbacks.ready('5511888888888@c.us');
    return { f, device };
  }
  const from = (chat: string, requestKey: string): IncomingMessage => ({
    ...message,
    actorId: `55119000000${chat}@c.us`,
    chatId: `55119000000${chat}@c.us`,
    requestKey,
    text: requestKey,
  });

  it('holds back only the chat of a message that fails, in order, and says so', async () => {
    const { f, device } = await linked();
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const item of [
        from('01', 'first-of-a'),
        from('01', 'second-of-a'),
        from('02', 'only-of-b'),
      ]) {
        await device.callbacks.message(item);
      }
      const told: string[] = [];
      let broken = true;
      const receive: typeof f.receive = (id, input, generation) => {
        told.push(input.requestKey);
        if (broken && input.requestKey === 'first-of-a') throw new Error('storage unavailable');
        return f.receive(id, input, generation);
      };

      await f.whatsapp.tick(receive);
      expect(told).toEqual(['first-of-a', 'only-of-b']);
      expect((await pendingInbox(f.store)).length).toBe(2);
      expect(log.mock.calls.flat().join('\n')).toContain('whatsapp.inbox.failed');

      // Inside its wait the failed message is not tried, and nothing passes it.
      told.length = 0;
      f.advance(1_000);
      await f.whatsapp.tick(receive);
      expect(told).toEqual([]);

      f.advance(1_000);
      await f.whatsapp.tick(receive);
      expect(told).toEqual(['first-of-a']);

      told.length = 0;
      broken = false;
      f.advance(4_000);
      await f.whatsapp.tick(receive);
      expect(told).toEqual(['first-of-a', 'second-of-a']);
      expect(await pendingInbox(f.store)).toHaveLength(0);
    } finally {
      log.mockRestore();
    }
  });

  it('tells a device what not to download: a repeat, or a chat that is paused', async () => {
    const { f, device } = await linked();
    const address = from('03', 'with-a-photo');

    expect(await device.callbacks.admit(address)).toBe(true);
    // Asking stores nothing: only the message itself, once downloaded, enters the inbox.
    expect(await pendingInbox(f.store)).toHaveLength(0);

    await device.callbacks.message(address);
    expect(await device.callbacks.admit(address)).toBe(false);

    await f.channels.update(f.profile.id, f.binding.id, { enabled: false });
    const paused = from('03', 'while-paused');
    expect(await device.callbacks.admit(paused)).toBe(false);
    await f.channels.update(f.profile.id, f.binding.id, { enabled: true });
    // It was received during the pause, so it stays discarded and is not read when it resumes.
    expect(await device.callbacks.admit(paused)).toBe(false);
    // Pausing also let go of what was waiting, as it always has.
    expect(await pendingInbox(f.store)).toHaveLength(0);
  });
});

describe('deleting a profile with a live WhatsApp connection', () => {
  it('closes the linked device even when the worker only learns of it through the database', async () => {
    // Two independent `WhatsAppConnections` stand in for the API and worker running as
    // separate processes: they share nothing but the store, exactly as they would over a real
    // network. The API side never touches `worker`'s in-memory device map directly — the only
    // channel between them is what each can read back from Postgres.
    const services = await testServices();
    const box = new SecretBox({ activeKeyId: 'v1', keys: { v1: randomBytes(32) } });
    const sockets: Array<{ channelId: string; open: boolean }> = [];

    const factory: DeviceFactory = async (id) => {
      // A real external effect a test can observe without reading `WhatsAppConnections`'s own
      // bookkeeping: whether this device's socket considers itself open.
      const socket = { channelId: id, open: true };
      sockets.push(socket);

      return {
        start: async () => {},
        send: async () => 'wa-sent',
        typing: async () => {},
        stop: async () => {
          socket.open = false;
        },
      };
    };

    const worker = new WhatsAppConnections(services.store, box, factory);
    const registry = new ChannelRegistry([new WhatsAppChannel(worker)]);
    const channels = new Channels(services, fetch, registry);
    services.profiles.useBeforeDelete((profileId, tx) => channels.revokeAll(profileId, tx));

    const profile = await services.profiles.createProfile({
      name: 'WhatsApp',
      model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
    });
    const binding = await channels.connect(profile.id, { type: 'whatsapp' });

    try {
      await worker.connect(profile.id, binding.id);
      await worker.tick(async () => undefined);

      const socket = sockets.find((item) => item.channelId === binding.id);
      if (!socket) throw new Error('Device missing');
      expect(socket.open).toBe(true);
      expect(await worker.canSend(binding.id)).toBe(false); // not "ready" yet, but the device exists

      // The delete runs on the API side, through the profile's own transaction — the worker
      // does not observe it until its next poll, exactly as two processes would behave.
      await services.profiles.deleteProfile(profile.id);
      expect(socket.open).toBe(true); // the cascade already ran; the worker has not polled yet

      await worker.tick(async () => undefined);

      // The channel row is gone with the profile, so the worker can no longer find this
      // connection through `listConnections()` — the external effect proves the device was
      // still told to stop despite that.
      expect(socket.open).toBe(false);
      expect(await worker.canSend(binding.id)).toBe(false);
    } finally {
      await worker.stop();
    }
  });
});

it.each(['image', 'speech'] as const)(
  'delivers generated %s to WhatsApp once without substituting a text link',
  async (kind) => {
    const f = await setup();
    try {
      await f.whatsapp.connect(f.profile.id, f.binding.id);
      await f.whatsapp.tick(f.receive);
      await f.devices[0]?.callbacks.ready('5511888888888@c.us');
      await f.devices[0]?.callbacks.message(message);
      await f.whatsapp.tick(f.receive);
      await f.approve();
      const provider = await f.services.providers.createProvider({
        name: 'OpenAI',
        kind: 'openai',
        secret: 'synthetic-openai-media-key-1234567890',
      });
      // Previously configured OpenAI media models return native Ogg voice notes.
      await writeModelDefaults(
        f.store.db,
        modelDefaultsInputSchema.parse({
          [kind]: {
            providerId: provider.id,
            modelId: kind === 'image' ? 'gpt-image-2' : 'gpt-4o-mini-tts',
          },
        }),
        new Date(),
      );
      let requests = 0;
      f.services.media = new Media(
        f.store,
        f.services.providers,
        f.services.gatewayVault,
        async () => {
          requests++;
          return kind === 'image'
            ? Response.json({ data: [{ b64_json: Buffer.from('png fixture').toString('base64') }] })
            : new Response('OggS synthetic fixture');
        },
      );
      const [run] = await f.services.runs.recent(f.profile.id);
      if (!run) throw new Error('Missing run');
      const first = await f.services.media.generate(run, kind, 'Hello', undefined, 'media-call');
      expect(
        await f.services.media.generate(run, kind, 'Hello', undefined, 'media-call'),
      ).toMatchObject({ mediaId: first.mediaId });
      await f.channels.dispatch();
      await f.channels.dispatch();
      expect(requests).toBe(1);
      const mediaMessages = f.sent.filter((message) => message.media);
      expect(mediaMessages).toHaveLength(1);
      expect(mediaMessages[0]?.media?.mimeType).toBe(kind === 'image' ? 'image/png' : 'audio/ogg');
      expect(mediaMessages[0]?.chatId).toBe(actorId);
      expect(
        (await f.channels.deliveries(f.profile.id)).find(
          (delivery) => delivery.mediaId === first.mediaId,
        )?.status,
      ).toBe('sent');
    } finally {
      await f.whatsapp.stop();
      await f.app.close();
    }
  },
);

it('sends an agent reaction through the paired device and fences it after disconnect', async () => {
  const f = await setup();
  f.services.sessions.useReactionDelivery((...args) => f.channels.queueReaction(...args));
  try {
    await f.channels.update(f.profile.id, f.binding.id, { allowAllContacts: true });
    await f.whatsapp.connect(f.profile.id, f.binding.id);
    await f.whatsapp.tick(f.receive);
    const device = f.devices[0];
    if (!device) throw new Error('Device missing');
    await device.callbacks.ready('5511888888888@c.us');
    await device.callbacks.message({ ...message, channelMessage: { id: 'native-original' } });
    await f.whatsapp.tick(f.receive);
    const [contact] = await f.channels.contacts(f.profile.id);
    if (!contact?.sessionId) throw new Error('Conversation missing');
    const [received] = await f.services.sessions.messages(f.profile.id, contact.sessionId);
    const [run] = await f.services.runs.activities(f.profile.id);
    if (!received || !run) throw new Error('Incoming message missing');
    await f.services.sessions.react(
      f.profile.id,
      contact.sessionId,
      received.id,
      { emoji: '👍' },
      'agent',
      run.id,
    );
    await f.channels.dispatch();
    expect(f.reactions).toEqual([
      { chatId: actorId, reaction: { messageId: 'native-original', fromMe: false, emoji: '👍' } },
    ]);
    expect(f.sent).toHaveLength(0);
    await f.services.sessions.react(
      f.profile.id,
      contact.sessionId,
      received.id,
      { emoji: '🎉' },
      'agent',
      run.id,
    );
    await f.whatsapp.disconnect(f.profile.id, f.binding.id);
    await f.channels.dispatch();
    expect(f.reactions).toHaveLength(1);
  } finally {
    await f.channels.stop();
    await f.whatsapp.stop();
    await f.app.close();
  }
});
