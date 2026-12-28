import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionGlobalConfig } from 'motion/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keys } from '../lib/query/keys';
import { useAgentOverlay } from '../lib/stores/agent-overlay';
import { useOnboarding } from '../lib/stores/onboarding';
import { memoryNavigation } from '../platform/navigation';
import { agentClient } from '../test/agent';
import { librarySkills, profile } from '../test/fixtures';
import { goTo } from '../test/route';
import { ChatsApp } from './chats';
import { GatewayThreads } from './gateway-threads';
import { WebApp } from './web-app';

beforeEach(() => {
  useOnboarding.setState({ completed: true, requested: false, departed: undefined });
  useAgentOverlay.setState({ editingId: undefined, maintenance: undefined });
  gateway.skills.mockResolvedValue(librarySkills);
  gateway.profiles.mockResolvedValue([profile]);
});

// The screen's own pieces stand in for themselves; what is under test is where they open.
vi.mock('../components/sessions', () => ({
  Sessions: () => <p data-conversation>Conversation</p>,
}));
vi.mock('../components/sessions/history', () => ({
  History: ({ sessionId, profileId }: { sessionId: string; profileId: string }) => (
    <p data-history={profileId}>{sessionId}</p>
  ),
}));
vi.mock('./gateway-pages', () => ({
  GatewayPage: ({ page }: { page: string }) => <p>Gateway page {page}</p>,
  GatewayPageWaiting: () => null,
}));
vi.mock('./artifacts/artifacts-screen', () => ({ Library: () => <p>Artifacts page</p> }));
vi.mock('./schedules/schedules-screen', () => ({ SchedulesScreen: () => <h1>Schedules</h1> }));
vi.mock('./plugins/plugins-screen', () => ({ Catalog: () => <p data-plugins>Plugins</p> }));
vi.mock('./plugins/connector-page', () => ({
  ConnectorPage: ({ id }: { id: string }) => <p data-connector>Connector {id}</p>,
}));
vi.mock('../components/notifications/chat-notices', () => ({ ChatNotices: () => null }));
vi.mock('../lib/query/stream', () => ({ useEventStream: () => {} }));
const gateway = vi.hoisted(() => ({
  learningThread: vi.fn(),
  deleteProfile: vi.fn(),
  profiles: vi.fn(),
  createSkill: vi.fn(),
  importSkill: vi.fn(),
  skills: vi.fn(),
}));
vi.mock('../lib/query/client', () => ({
  panelApi: () => ({
    learningThread: gateway.learningThread,
    deleteProfile: gateway.deleteProfile,
    profiles: gateway.profiles,
    skills: gateway.skills,
    createSkill: gateway.createSkill,
    importSkill: gateway.importSkill,
    builtinSkills: async () => [],
    health: async () => ({ status: 'ok', version: '1.4.0', mode: 'server' }),
    releases: async () => ({ version: '1.4.0', behind: 0, notes: [], updates: [], unseen: [] }),
    repository: async () => ({ stars: 12 }),
  }),
}));

const chat = `/agents/${profile.id}/sessions/s-1`;
const sessions = [
  {
    id: 's-1',
    profileId: profile.id,
    title: 'Release checks',
    channel: 'gateway',
    createdAt: '2026-10-20T00:00:00Z',
  },
];

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  document.body.innerHTML = '';
  (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport(
    { width: 1024, height: 768 },
  );
});

async function render(at: string, client?: QueryClient, panel = <WebApp />) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const cache =
    client ??
    agentClient({
      profile,
      slices: {
        sessions: sessions as never,
        projects: [],
        channels: [],
        contacts: [],
        activities: [],
      },
    });
  goTo(at);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(<QueryClientProvider client={cache}>{panel}</QueryClientProvider>),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return host;
}

// Settings are a page over the app now, not a dialog over it.
const dialog = () => document.querySelector('[data-app-page]');
const press = async (name: string) => {
  const target = [...document.querySelectorAll('button')].find(
    (item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name,
  );
  await act(async () => target?.click());
};
const pressEscape = () =>
  act(async () =>
    dialog()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );

async function chooseAgentAction(name: string) {
  const agent = document.querySelector('button[aria-label="Agent"]');
  expect(agent).toBeDefined();
  await act(async () => {
    agent?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
    );
  });
  const remove = await vi.waitFor(() => {
    const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === name,
    );
    if (!entry) throw new Error(`${name} is missing from the agent context menu`);
    return entry;
  });
  await act(async () => remove.click());
}

it('opens Settings on the page its address names, over the agent’s chats', async () => {
  const host = await render('/settings/models');

  expect(dialog()?.textContent).toContain('Gateway page models');
  expect(host.querySelector('[data-conversation]')).not.toBeNull();
  // One list: the web keeps no other gateway to tell its pages apart from.
  const nav = dialog()?.querySelector('nav[aria-label="Settings"]');
  expect(nav?.querySelectorAll('button').length).toBeGreaterThan(5);
  expect(nav?.textContent).not.toMatch(/^.*\bApp\b/);
});

it('sends the old Integrations addresses, which GitHub and X send the owner back to, on to that connector', async () => {
  const host = await render('/settings/integrations/github?github=installed');

  // With the outcome still in the query, for the connector's page to say.
  expect(memoryNavigation.current()).toBe(`/plugins/github/web?github=installed`);
  expect(host.querySelector('[data-connector]')?.textContent).toBe('Connector github');
  expect(dialog()).toBeNull();
  for (const unmount of roots.splice(0)) act(unmount);

  const back = await render('/settings/integrations?x=connected');
  expect(memoryNavigation.current()).toBe(`/plugins/x/web?x=connected`);
  expect(back.querySelector('[data-connector]')?.textContent).toBe('Connector x');
  for (const unmount of roots.splice(0)) act(unmount);

  // With nothing to say, the old address is only Plugins.
  const plain = await render('/settings/integrations');
  expect(memoryNavigation.current()).toBe(`/plugins`);
  expect(plain.querySelector('[data-plugins]')).not.toBeNull();
});

it('sends the addresses of Apps and MCP servers, once pages of Settings, on to Plugins', async () => {
  for (const address of ['/settings/apps', '/settings/mcp-servers']) {
    const host = await render(address);

    expect(memoryNavigation.current()).toBe(`/plugins`);
    expect(host.querySelector('[data-plugins]')).not.toBeNull();
    expect(dialog()).toBeNull();
    for (const unmount of roots.splice(0)) act(unmount);
  }
});

it('keeps the address on the settings page open, and goes back to the chat on close', async () => {
  await render(chat);
  await press('Settings');
  expect(memoryNavigation.current()).toBe('/settings');

  await press('Providers');
  expect(memoryNavigation.current()).toBe('/settings/providers');
  expect(dialog()?.textContent).toContain('Gateway page providers');

  await pressEscape();
  expect(memoryNavigation.current()).toBe(chat);
});

const editDialog = () =>
  [...document.querySelectorAll('[role="dialog"]')].find((item) =>
    item.textContent?.includes('Edit bot'),
  );

it('edits an agent in a dialog over the current chat', async () => {
  await render(chat);
  await press('Agent settings');

  expect(memoryNavigation.current()).toBe(chat);
  expect(editDialog()?.querySelector('input')?.value).toBe(profile.name);
  expect(editDialog()?.textContent).not.toContain('Instructions');
  expect(editDialog()?.textContent).not.toContain('Summary');
  expect(editDialog()?.textContent).not.toContain('Boundaries');
  expect(editDialog()?.textContent).not.toContain('Danger zone');
  expect(editDialog()?.textContent).not.toContain('Compact conversations');

  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(editDialog()).toBeUndefined();
  expect(memoryNavigation.current()).toBe(chat);
});

it('opens the edit dialog from a legacy agent settings address', async () => {
  await render(`/agents/${profile.id}/settings`);

  expect(editDialog()?.querySelector('input')?.value).toBe(profile.name);
  expect(editDialog()?.textContent).not.toContain('Instructions');
  expect(memoryNavigation.current()).toBe(`/agents/${profile.id}/sessions`);
});

it('deletes from the agent context menu and then opens the next agent’s chats', async () => {
  // Chats fade out behind the farewell, which happy-dom would never finish.
  MotionGlobalConfig.skipAnimations = true;
  const other = { ...profile, id: '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'Harbor Desk' };
  gateway.deleteProfile.mockResolvedValue(undefined);
  const client = agentClient({
    profile,
    profiles: [profile, other],
    slices: {
      sessions: sessions as never,
      projects: [],
      channels: [],
      contacts: [],
      activities: [],
    },
  });
  for (const key of [keys.sessions, keys.projects, keys.channels, keys.contacts, keys.activities]) {
    client.setQueryData(key(other.id), []);
  }
  await render(chat, client);

  await chooseAgentAction('Delete');
  expect(gateway.deleteProfile).not.toHaveBeenCalled();
  const phrase = [...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')].at(-1);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      phrase,
      profile.name,
    );
    phrase?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press('Delete agent');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

  expect(gateway.deleteProfile).toHaveBeenCalledWith(profile.id);
  // Seen off first, and only then on to what is left.
  expect(document.body.textContent).toContain('Goodbye.');
  await act(async () => useOnboarding.getState().seenOff());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(memoryNavigation.current()).toBe(`/agents/${other.id}/sessions`);
  MotionGlobalConfig.skipAnimations = false;
});

it.each(['Channels', 'Contacts', 'Schedules'])(
  'opens %s in the conversation pane',
  async (title) => {
    const host = await render(chat);
    await chooseAgentAction(title);
    expect(memoryNavigation.current()).toBe(`/agents/${profile.id}/${title.toLowerCase()}`);
    expect(host.querySelector('main h1')?.textContent).toBe(title);
    expect(
      host.querySelector('nav[aria-label="Breadcrumb"] [aria-current="page"]')?.textContent,
    ).toBe(title);
    expect(host.querySelector('[data-chat-sidebar]')).not.toBeNull();
    expect(host.querySelector('[data-conversation]')).toBeNull();
    expect(dialog()).toBeNull();
  },
);

it('opens the learning thread in the main pane without listing it among conversations', async () => {
  gateway.learningThread.mockResolvedValue({ sessionId: 'learning-1' });
  const host = await render(chat);
  await chooseAgentAction('Learning');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(memoryNavigation.current()).toBe(`/agents/${profile.id}/learning`);
  expect(host.querySelector('section[aria-label="Learning"] header')).toBeNull();
  expect(host.querySelector('main [data-history]')?.textContent).toBe('learning-1');
  expect(host.querySelector('main [data-history]')?.getAttribute('data-history')).toBe(profile.id);
  expect(host.querySelector('[data-chat-sidebar]')?.textContent).not.toContain('learning-1');
  expect(host.querySelector('[data-conversation]')).toBeNull();
  expect(dialog()).toBeNull();
});

it('explains the empty learning history before the first review', async () => {
  gateway.learningThread.mockResolvedValue({ sessionId: null });
  const host = await render(`/agents/${profile.id}/learning`);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(host.querySelector('main')?.textContent).toContain('Automatic reviews will appear here');
});

it('opens private memories in the chat pane from the agent menu', async () => {
  const client = agentClient({
    profile,
    slices: {
      sessions: sessions as never,
      projects: [],
      channels: [],
      contacts: [],
      activities: [],
    },
  });
  client.setQueryData(keys.memories(profile.id), [
    {
      key: 'green-tea',
      content: 'Prefers green tea.',
      version: 1,
      links: [],
      projectIds: [],
      updatedAt: profile.updatedAt,
    },
  ]);

  const host = await render(chat, client);
  await chooseAgentAction('Memories');
  const path = `/agents/${profile.id}/memories`;
  expect(memoryNavigation.current()).toBe(path);
  expect(host.querySelector('main h1')?.textContent).toBe('Memories');
  expect(host.querySelector('[data-conversation]')).toBeNull();
  expect(host.querySelector('[data-chat-sidebar]')).not.toBeNull();
  expect(dialog()).toBeNull();
  const item = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('green-tea'),
  );
  expect(item).toBeDefined();
  await act(async () => item?.click());
  expect(memoryNavigation.current()).toBe(`${path}?memory=green-tea`);
  expect(host.querySelector('main')?.textContent).toContain('Prefers green tea.');
});

it('lists the complete catalog and keeps the agent sidebar when opening any skill', async () => {
  const client = agentClient({
    profile,
    slices: {
      sessions: sessions as never,
      projects: [],
      channels: [],
      contacts: [],
      activities: [],
    },
  });
  client.setQueryData(keys.skills(profile.id), librarySkills);
  client.setQueryData(keys.builtinSkills(profile.id), [
    {
      name: 'web-research',
      description: 'Search public pages.',
      instructions: 'Read first.',
      enabled: true,
    },
  ]);
  const host = await render(chat, client);
  await chooseAgentAction('Skills');
  const path = `/agents/${profile.id}/skills`;
  expect(memoryNavigation.current()).toBe(path);
  const main = host.querySelector('main');
  expect(main?.textContent).toContain('trip-planning');
  expect(main?.textContent).toContain('invoice-check');
  expect(main?.textContent).toContain('standup-notes');
  expect(main?.textContent).toContain('web-research');
  expect(main?.textContent).toContain('Built-in');
  expect(host.querySelector('[data-conversation]')).toBeNull();
  const item = [...(main?.querySelectorAll('button') ?? [])].find((button) =>
    button.textContent?.includes('web-research'),
  );
  expect(item).toBeDefined();
  await act(async () => item?.click());
  expect(memoryNavigation.current()).toBe(`${path}/web-research`);
  expect(host.querySelector('[data-chat-sidebar]')).not.toBeNull();
  expect(host.querySelector('main')?.textContent).toContain('Read first.');
  await act(async () =>
    document
      .querySelector<HTMLAnchorElement>(
        'nav[aria-label="Breadcrumb"] a:last-of-type[href$="/skills"]',
      )
      ?.click(),
  );
  expect(memoryNavigation.current()).toBe(path);
});

it('creates and imports skills from Add and opens their details under Skills', async () => {
  const path = `/agents/${profile.id}/skills`;
  const created = {
    ...librarySkills[1],
    name: 'new-skill',
    description: 'Do a task.',
    instructions: 'Read it.',
  };
  gateway.createSkill.mockImplementationOnce(async () => {
    gateway.skills.mockResolvedValue([...librarySkills, created]);
    return created;
  });
  const imported = { ...created, name: 'imported-skill' };
  gateway.importSkill.mockImplementationOnce(async () => {
    gateway.skills.mockResolvedValue([...librarySkills, created, imported]);
    return [imported];
  });
  await render(path);

  async function add(name: string) {
    await press('Add');
    const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === name,
    );
    expect(entry).toBeDefined();
    await act(async () => entry?.click());
  }
  async function fill(selector: string, value: string) {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (!field) throw new Error(`Missing ${selector}`);
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field) as object, 'value')?.set?.call(
        field,
        value,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  await add('Create skill');
  await fill('input[name="name"]', 'new-skill');
  await fill('input[name="description"]', 'Do a task.');
  await fill('textarea[name="instructions"]', 'Read it.');
  await press('Create');
  await vi.waitFor(() => expect(memoryNavigation.current()).toBe(`${path}/new-skill`));
  expect(gateway.createSkill).toHaveBeenCalledWith(profile.id, {
    name: 'new-skill',
    description: 'Do a task.',
    instructions: 'Read it.',
  });
  await act(async () =>
    document
      .querySelector<HTMLAnchorElement>(
        'nav[aria-label="Breadcrumb"] a:last-of-type[href$="/skills"]',
      )
      ?.click(),
  );

  await add('Import skill');
  const repository = 'https://github.com/example/skills/tree/main/example';
  await fill('[role="dialog"] input[type="url"]', repository);
  await press('Import');
  await vi.waitFor(() => expect(memoryNavigation.current()).toBe(`${path}/imported-skill`));
  expect(gateway.importSkill).toHaveBeenCalledWith(profile.id, repository);
});

it('sends a browser without a session to sign in', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  gateway.profiles.mockRejectedValue(new Error('Owner session required'));
  await render(chat, client);

  expect(memoryNavigation.current()).toBe('/sign-in');
});

it('shows a phone the chats first, and the conversation once one is opened', async () => {
  (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport(
    { width: 390, height: 844 },
  );
  const host = await render(`/agents/${profile.id}/sessions`);

  const conversation = () => host.querySelector('[data-conversation]');
  expect(host.querySelector('nav[aria-label="Chats"]')).not.toBeNull();
  expect(conversation()).toBeNull();

  await press('Release checks');
  expect(host.querySelector('nav[aria-label="Chats"]')).toBeNull();
  expect(conversation()).not.toBeNull();

  await press('Chats');
  expect(memoryNavigation.current()).toBe(`/agents/${profile.id}/sessions`);
  expect(host.querySelector('nav[aria-label="Chats"]')).not.toBeNull();
});

it('opens the bare agent address on chats', async () => {
  await render(`/agents/${profile.id}`);
  expect(memoryNavigation.current()).toBe(`/agents/${profile.id}/sessions`);
  expect(dialog()).toBeNull();
});

it('keeps the expanded agent and the same thread rows on Artifacts and Plugins', async () => {
  const gatewayId = 'workspace-navigation';
  const host = await render(
    chat,
    undefined,
    <ChatsApp
      threadTree={(profileId, rows, profiles) => (
        <GatewayThreads
          gateways={[
            {
              id: gatewayId,
              name: 'This computer',
              available: false,
              status: 'Not answering',
              connection: {
                origin: 'https://workspace.example.test',
                headers: {},
                credentials: 'same-origin',
              },
            },
          ]}
          activeGatewayId={gatewayId}
          activeProfileId={profileId}
          activeThreads={rows}
          activeProfiles={profiles}
          open={vi.fn()}
        />
      )}
    />,
  );
  const disclosure = () => host.querySelector(`button[aria-label="Threads for ${profile.name}"]`);
  const thread = () =>
    [...host.querySelectorAll('[data-chat-sidebar] button')].find((button) =>
      button.textContent?.includes('Release checks'),
    );
  const original = thread();
  const agent = disclosure();
  expect(original).toBeDefined();
  expect(agent?.getAttribute('aria-expanded')).toBe('true');
  for (const [label, path] of [
    ['Artifacts', '/artifacts'],
    ['Plugins', '/plugins'],
    ['Agents', chat],
  ] as const) {
    await press(label);
    expect(memoryNavigation.current()).toBe(path);
    expect(disclosure()).toBe(agent);
    expect(disclosure()?.getAttribute('aria-expanded')).toBe('true');
    expect(thread()).toBe(original);
  }
});

it('switches between workspace pages and returns to the open thread from the rail', async () => {
  const host = await render(chat);
  let rail = host.querySelector('nav[aria-label="Workspace"]');
  expect(
    [...(rail?.querySelectorAll('button') ?? [])].map((button) =>
      button.getAttribute('aria-label'),
    ),
  ).toEqual(['Agents', 'Artifacts', 'Plugins', 'Settings']);

  const go = async (name: string, path: string) => {
    await act(async () =>
      rail?.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)?.click(),
    );
    expect(memoryNavigation.current()).toBe(path);
  };
  await press('Hide the sidebar');
  expect(host.querySelector('nav[aria-label="Chats"]')).toBeNull();
  expect(host.querySelector('nav[aria-label="Workspace"]')).toBeNull();
  await press('Show the sidebar');
  rail = host.querySelector('nav[aria-label="Workspace"]');
  await go('Artifacts', `/artifacts`);
  expect(host.querySelector('nav[aria-label="Chats"]')).not.toBeNull();
  await go('Plugins', `/plugins`);
  expect(host.querySelector('nav[aria-label="Chats"]')).not.toBeNull();
  expect(memoryNavigation.canGoBack()).toBe(true);
  await act(async () => memoryNavigation.back());
  expect(memoryNavigation.current()).toBe(`/artifacts`);
  expect(memoryNavigation.canGoForward()).toBe(true);
  await act(async () => memoryNavigation.forward());
  expect(memoryNavigation.current()).toBe(`/plugins`);
  expect(host.querySelector('nav[aria-label="Chats"]')).not.toBeNull();
  await go('Agents', chat);
  expect(host.querySelector('nav[aria-label="Chats"]')).not.toBeNull();
});
