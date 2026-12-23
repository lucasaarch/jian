import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Channel, Contact, GatewayApi, NewChannel } from '../../lib/api';
import { keys } from '../../lib/query/keys';
import { memoryNavigation } from '../../platform/navigation';
import { AgentCache, agentClient } from '../../test/agent';
import { profile } from '../../test/fixtures';
import { ChannelsPage } from './channels-page';
import { ContactsPage } from './contacts-page';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
const actions = vi.hoisted(() => ({ api: {} as GatewayApi }));
vi.mock('../../lib/workspace', () => ({
  useActions: () => ({
    api: actions.api,
    // As the panel's own: false when the action failed.
    mutate: (action: () => Promise<unknown>) =>
      action().then(
        () => true,
        () => false,
      ),
    busy: false,
  }),
}));

const telegram: Channel = {
  id: '0d7c2a91-5b3e-4f6a-9c8d-1e2f3a4b5c6d',
  profileId: profile.id,
  type: 'telegram',
  enabled: true,
  allowAllContacts: false,
  createdAt: '2026-10-01T00:00:00Z',
};
const guest: Contact = {
  id: '6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  profileId: profile.id,
  channelId: telegram.id,
  type: 'telegram',
  scope: 'direct',
  actorId: '424242',
  chatId: '424242',
  displayName: 'Mira Holt',
  status: 'approved',
  aiEnabled: true,
  isOwner: false,
  createdAt: '2026-10-02T00:00:00Z',
  updatedAt: '2026-10-02T00:00:00Z',
};
const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function render(
  channels: Channel[] = [],
  contacts: Contact[] = [],
  fail = false,
  mode: 'server' | 'local' = 'server',
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const refuse = async () => {
    if (fail) throw new Error('Synthetic save failure');
  };
  const api = {
    createChannel: vi.fn(async (_profileId: string, body: NewChannel) => {
      await refuse();
      return { ...telegram, id: 'created-channel', type: body.type, webhookToken: 'unused' };
    }),
    updateChannel: vi.fn(refuse),
    updateContact: vi.fn(refuse),
    connect: vi.fn(async () => {}),
    connection: vi.fn(async () => ({ status: channels.length ? 'connected' : 'connecting' })),
    disconnect: vi.fn(async () => ({ status: 'disconnected' })),
  };
  actions.api = api as unknown as GatewayApi;
  const client = agentClient({ profile, slices: { channels, contacts, groups: [] } });
  client.setQueryData(keys.gateway, { status: 'ok', mode });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(
      <AgentCache client={client} profile={profile}>
        {contacts.length ? <ContactsPage /> : <ChannelsPage />}
      </AgentCache>,
    ),
  );
  return { api };
}

const dialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);
const press = async (name: string, within: ParentNode = document) => {
  const target = [...within.querySelectorAll<HTMLElement>('button, [role="switch"]')].find(
    (item) =>
      item.getAttribute('aria-label') === name ||
      item.textContent?.trim() === name ||
      // A switch on a settings row is named by the row's title.
      document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent === name,
  );
  if (!target) throw new Error(`No ${name} button`);
  await act(async () => target.click());
};
const field = (label: string) => {
  const tag = [...document.querySelectorAll('label')].find((item) => item.textContent === label);
  return tag ? (document.getElementById(tag.htmlFor) as HTMLInputElement | null) : null;
};
const type = (input: HTMLInputElement | HTMLTextAreaElement | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, 'value')?.set?.call(
      input,
      value,
    );
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });

async function add(kind: string) {
  await press(`Connect ${kind}`);
}

it('connects Telegram with its bot token alone, and pairs nothing', async () => {
  const { api } = await render();
  await add('Telegram');

  await type(field('Bot token'), 'synthetic-bot-token');
  await press('Connect', dialog());

  expect(api.createChannel).toHaveBeenCalledWith(profile.id, {
    type: 'telegram',
    botToken: 'synthetic-bot-token',
  });
  expect(api.connect).not.toHaveBeenCalled();
});

it('asks for the public webhook URL when connecting Telegram on a local gateway', async () => {
  const { api } = await render([], [], false, 'local');
  await add('Telegram');

  expect(dialog()?.textContent).not.toContain('API Server');
  await type(field('Bot token'), 'synthetic-bot-token');
  await type(field('Public webhook URL'), 'https://desktop.example.test');
  await press('Connect', dialog());

  expect(api.createChannel).toHaveBeenCalledWith(profile.id, {
    type: 'telegram',
    botToken: 'synthetic-bot-token',
    webhookBaseUrl: 'https://desktop.example.test',
  });
});

it('starts pairing a WhatsApp device as soon as its channel exists', async () => {
  const { api } = await render();
  await add('WhatsApp');

  expect(api.createChannel).toHaveBeenCalledWith(profile.id, { type: 'whatsapp' });
  expect(api.connect).toHaveBeenCalledWith(profile.id, 'created-channel');
  await vi.waitFor(() => expect(document.body.textContent).toContain('Link a device'));
});

it('patches only what each of a channel’s switches changes', async () => {
  const { api } = await render([telegram]);
  await press('Configure Telegram');

  await press('Allow all contacts');
  await press('Channel enabled');

  expect(api.updateChannel).toHaveBeenNthCalledWith(1, profile.id, telegram.id, {
    allowAllContacts: true,
  });
  expect(api.updateChannel).toHaveBeenNthCalledWith(2, profile.id, telegram.id, {
    enabled: false,
  });
});

it('marks the selected direct contact as Owner', async () => {
  const { api } = await render([telegram], [guest]);
  await press('Owner · Mira Holt');

  expect(api.updateContact).toHaveBeenCalledExactlyOnceWith(profile.id, guest.id, {
    isOwner: true,
  });
  expect(api.updateChannel).not.toHaveBeenCalled();
});

it('requires confirmation before unlinking WhatsApp and pairs the same channel again', async () => {
  const { api } = await render([{ ...telegram, type: 'whatsapp' }]);
  await vi.waitFor(() => expect(document.body.textContent).toContain('Connected'));
  await press('Configure WhatsApp');
  await press('Disconnect');
  expect(api.disconnect).not.toHaveBeenCalled();
  await type(dialog()?.querySelector<HTMLInputElement>('form input') ?? null, 'WhatsApp');
  await press('Disconnect', dialog());
  expect(api.disconnect).toHaveBeenCalledWith(profile.id, telegram.id);
  await press('Connect WhatsApp');
  expect(api.connect).toHaveBeenCalledWith(profile.id, telegram.id);
  expect(api.createChannel).not.toHaveBeenCalled();
});

it('finds a contact, changes replies and opens their conversation', async () => {
  const { api } = await render([telegram], [{ ...guest, sessionId: 'front-desk' }]);
  const search = document.querySelector<HTMLInputElement>('input[type="search"]');
  await type(search, 'River');
  expect(document.body.textContent).toContain('No matching contacts');
  await type(search, 'hOlT');
  await press('AI replies for Mira Holt');
  expect(api.updateContact).toHaveBeenCalledWith(profile.id, guest.id, { aiEnabled: false });
  await press('View conversation');
  expect(memoryNavigation.current()).toBe(`/agents/${profile.id}/sessions/front-desk`);
});

it('shows one active crown and lets the owner remove it without exposing the action on rooms', async () => {
  const { api } = await render(
    [telegram],
    [
      { ...guest, isOwner: true },
      { ...guest, id: 'room', scope: 'group', displayName: 'Office' },
      { ...guest, id: 'pending', status: 'pending', displayName: 'Riley' },
    ],
  );
  const crowns = document.querySelectorAll('button[aria-label^="Owner ·"]');
  expect(crowns).toHaveLength(1);
  expect(crowns[0]?.getAttribute('aria-pressed')).toBe('true');
  await press('Owner · Mira Holt');
  expect(api.updateContact).toHaveBeenCalledWith(profile.id, guest.id, { isOwner: false });
});
