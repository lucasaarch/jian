import { EventEmitter } from 'node:events';
import { embedBotDescriptor } from '@jian/contracts';
import { makeWASocket } from 'baileys';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import type { IncomingMessage } from '../src/channels/channel.js';
import { createWhatsAppDeviceFactory } from '../src/channels/whatsapp/driver.js';

import { pictureOf } from '../src/media/picture.js';

vi.mock('baileys', async (original) => ({
  ...(await original<typeof import('baileys')>()),
  makeWASocket: vi.fn(),
}));
vi.mock('../src/channels/whatsapp/quiet.js', () => ({ quietLibsignal: () => {} }));

it('carries the private sender name through the socket and prefers saved contacts across LID and phone aliases', async () => {
  const ev = new EventEmitter();
  vi.mocked(makeWASocket).mockReturnValue({
    ev,
    end: async () => {},
  } as unknown as ReturnType<typeof makeWASocket>);
  const noop = async () => {};
  const received: IncomingMessage[] = [];
  const device = await createWhatsAppDeviceFactory()(
    'test',
    {
      load: async () => undefined,
      save: noop,
      clear: noop,
    },
    {
      qr: noop,
      ready: noop,
      disconnected: noop,
      failed: noop,
      admit: async () => true,
      message: async (message) => {
        received.push(message);
      },
    },
  );
  const phone = '5511000000001@s.whatsapp.net';
  const lid = '998877@lid';
  const emit = async (id: string, pushName: string) => {
    ev.emit('messages.upsert', {
      messages: [
        {
          key: { id, remoteJid: lid, remoteJidAlt: phone },
          pushName,
          message: { conversation: 'Hello' },
        },
      ],
    });
    await vi.waitFor(() => expect(received.at(-1)?.requestKey).toBe(id));
    return received.at(-1);
  };
  try {
    await device.start();
    expect(await emit('first', '  Robin West  ')).toMatchObject({
      actorId: '5511000000001@c.us',
      scope: 'direct',
      displayName: 'Robin West',
    });
    expect((await emit('blank', '   '))?.displayName).toBeUndefined();
    ev.emit('contacts.update', [{ id: phone, verifiedName: 'Harbor Studio' }]);
    expect((await emit('business', ''))?.displayName).toBe('Harbor Studio');
    ev.emit('contacts.upsert', [{ id: lid, phoneNumber: phone, name: 'Robin at Harbor' }]);
    ev.emit('contacts.update', [{ id: phone, notify: 'Robin W.' }]);
    expect((await emit('saved', 'Robin W.'))?.displayName).toBe('Robin at Harbor');
  } finally {
    await device.stop(false);
  }
});

it('uploads a full-bleed bot face to the paired account', async () => {
  let sent: Buffer | undefined;
  vi.mocked(makeWASocket).mockReturnValue({
    ev: new EventEmitter(),
    user: { id: '5511000000001@s.whatsapp.net' },
    query: async (node: { attrs: Record<string, string>; content: [{ content: Buffer }] }) => {
      expect(node.attrs).toMatchObject({ xmlns: 'w:profile:picture', type: 'set' });
      expect(node.attrs.target).toBeUndefined();
      sent = node.content[0].content;
    },
    end: async () => {},
  } as unknown as ReturnType<typeof makeWASocket>);
  const noop = async () => {};
  const device = await createWhatsAppDeviceFactory()(
    'test',
    { load: async () => undefined, save: noop, clear: noop },
    {
      qr: noop,
      ready: noop,
      disconnected: noop,
      failed: noop,
      admit: async () => true,
      message: noop,
    },
  );
  try {
    await device.start();
    await device.setPicture?.(
      await pictureOf(embedBotDescriptor('bot:shape=flower&color=graphite')),
    );
    if (!sent) throw new Error('Missing WhatsApp bot photo');
    const image = sharp(sent);
    expect(await image.metadata()).toMatchObject({
      format: 'jpeg',
      width: 640,
      height: 640,
      chromaSubsampling: '4:4:4',
    });
    const pixels = await image.raw().toBuffer();
    expect([...pixels.subarray(0, 3)]).toEqual([
      ...pixels.subarray((320 * 640 + 320) * 3, (320 * 640 + 321) * 3),
    ]);
    const eye = (294 * 640 + 243) * 3;
    expect(Math.min(...pixels.subarray(eye, eye + 3))).toBeGreaterThan(250);
  } finally {
    await device.stop(false);
  }
});
