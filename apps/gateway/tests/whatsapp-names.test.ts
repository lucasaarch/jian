import { EventEmitter } from 'node:events';
import { makeWASocket } from 'baileys';
import { expect, it, vi } from 'vitest';
import type { IncomingMessage } from '../src/channels/channel.js';
import { createWhatsAppDeviceFactory } from '../src/channels/whatsapp/driver.js';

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
