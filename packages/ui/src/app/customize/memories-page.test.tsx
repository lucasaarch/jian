import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { GatewayApi, Memory, Project } from '../../lib/api';
import { AgentCache } from '../../test/agent';
import { profile } from '../../test/fixtures';
import { MemoriesPage } from './memories-page';

const actions = vi.hoisted(() => ({ api: {} as GatewayApi }));
vi.mock('../../lib/workspace', () => ({
  useActions: () => ({
    api: actions.api,
    mutate: (action: () => Promise<unknown>) =>
      action().then(
        () => true,
        () => false,
      ),
    busy: false,
  }),
}));

const memory = (key: string, content: string, more: Partial<Memory> = {}) =>
  ({
    key,
    content,
    version: 2,
    links: [],
    projectIds: [],
    updatedAt: '2026-09-20T10:00:00Z',
    ...more,
  }) as unknown as Memory;

const harbor = { id: '7b1b0f0e-0000-4000-8000-000000000001', name: 'example/harbor' } as Project;
const memories = () => [
  memory('harbor-trip', 'The owner sails from Port Alder every second Saturday.', {
    links: ['tea'],
  }),
  memory('tea', 'Prefers green tea, no sugar.', {
    kind: 'preference',
    links: ['harbor-trip'],
    projectIds: [harbor.id],
  }),
];

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  document.body.innerHTML = '';
});

async function show(api: Partial<GatewayApi> = {}) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  actions.api = api as GatewayApi;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(
      <AgentCache profile={profile} slices={{ memories: memories(), projects: [harbor] }}>
        <MemoriesPage />
      </AgentCache>,
    ),
  );
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
    (item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name,
  );
const press = async (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`no ${name}`);
  await act(async () => found.click());
};
const node = (key: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="Open ${key}"]`);
const type = async (field: HTMLInputElement | null | undefined, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('offers search and creation on the graph, with no review button or lifetime selector', async () => {
  await show();
  expect(document.querySelector('canvas[aria-label="3D memory map"]')).toBeTruthy();
  expect(button('Search memories')).toBeDefined();
  expect(button('Add memory')).toBeDefined();
  expect(button('Review')).toBeUndefined();
  for (const name of ['List', 'Timeline', 'Permanent', 'Flash'])
    expect(button(name)).toBeUndefined();
});
it('searches text and pinned projects, and Enter opens the first match', async () => {
  await show();
  await press('Search memories');
  const field = document.querySelector<HTMLInputElement>('input[type="search"]');

  await type(field, 'harbor');
  // The key of one, and the project the other is pinned to.
  expect(node('harbor-trip')).toBeTruthy();
  expect(node('tea')).toBeTruthy();
  await type(field, 'green tea');
  expect(button('fact')).toBeUndefined();
  expect(button('preference')).toBeDefined();
  expect(node('harbor-trip')).toBeNull();
  expect(node('tea')).toBeTruthy();

  await act(async () =>
    field?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(document.querySelector('aside h2')?.textContent).toBe('tea');
});

it('opens a memory in the detail panel and follows its connections', async () => {
  await show();
  await act(async () => node('harbor-trip')?.click());

  expect(document.querySelector('aside h2')?.textContent).toBe('harbor-trip');

  expect(document.body.textContent).toContain('Port Alder');
  expect(button('Details')?.getAttribute('aria-expanded')).toBe('false');
  await press('Details');
  expect(button('Details')?.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('dl[aria-label="Details"]')?.textContent).not.toContain('v2');
  expect(button('Unlink tea')).toBeDefined();

  // A linked memory opens in its place.
  await act(async () =>
    document.querySelector<HTMLButtonElement>('aside [aria-label="Open tea"]')?.click(),
  );
  expect(document.querySelector('aside h2')?.textContent).toBe('tea');

  await press('Overview');
  await vi.waitFor(() => expect(document.querySelector('aside')).toBeNull());
});

it('rewrites the text against the version on screen', async () => {
  const edit = vi.fn(async () => ({}));
  await show({ editMemory: edit } as unknown as Partial<GatewayApi>);
  await act(async () => node('tea')?.click());
  await press('Edit');

  const area = document.querySelector('textarea');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      area,
      'Prefers jasmine tea.',
    );
    area?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press('Save');

  expect(edit).toHaveBeenCalledWith(profile.id, 'tea', 'Prefers jasmine tea.', 2);
});

it('links, unlinks and unpins from the open memory', async () => {
  const link = vi.fn(async () => ({}));
  const unlink = vi.fn(async () => ({}));
  const pin = vi.fn(async () => ({}));
  await show({
    linkMemories: link,
    unlinkMemories: unlink,
    setMemoryProjects: pin,
  } as unknown as Partial<GatewayApi>);
  await act(async () => node('tea')?.click());

  await press('Unlink harbor-trip');
  expect(unlink).toHaveBeenCalledWith(profile.id, 'tea', 'harbor-trip');

  await press(`Remove ${harbor.name}`);
  expect(pin).toHaveBeenCalledWith(profile.id, 'tea', []);
});

it('forgets a memory only once the owner confirms it', async () => {
  const forget = vi.fn(async () => ({}));
  await show({ forget } as unknown as Partial<GatewayApi>);
  await act(async () => node('harbor-trip')?.click());

  await press('More');
  await press('Forget');
  const confirm = button('Forget memory') as HTMLButtonElement | undefined;
  expect(confirm?.disabled).toBe(true);
  expect(forget).not.toHaveBeenCalled();

  await type(confirm?.closest('[role="dialog"]')?.querySelector('input'), 'forget');
  await act(async () => confirm?.click());

  expect(forget).toHaveBeenCalledWith(profile.id, 'harbor-trip');
});

it('keeps the historical date visible in the filter count until cleared', async () => {
  await show();
  await press('Search memories');
  await press('Filters');
  expect(document.body.textContent).not.toContain('All types');
  await press('As of date');
  const day = document.querySelector<HTMLButtonElement>('button[aria-label^="Monday,"]');
  expect(day).toBeTruthy();
  await act(async () => day?.click());
  await press('Filters (1)');
  expect(button('Filters (1)')?.getAttribute('aria-expanded')).toBe('false');
  await press('Filters (1)');
  const date = [...document.querySelectorAll('button')].find((item) =>
    item.textContent?.startsWith('As of '),
  );
  await act(async () => date?.click());
  await press('Clear date');
  expect(button('As of date')).toBeDefined();
  expect(button('Filters')?.getAttribute('aria-expanded')).toBe('true');
});

it('shows only available memory types as color filters in the legend', async () => {
  await show();
  const types = [...document.querySelectorAll<HTMLElement>('ul[aria-label="Memory types"] li')];
  expect(document.querySelector('h2')?.textContent).toBe('Filters');
  expect(types.map((item) => item.textContent)).toEqual(['fact', 'preference']);
  const colors = types.map((item) => item.querySelector('span')?.style.backgroundColor);
  expect(colors.every(Boolean)).toBe(true);
  expect(new Set(colors).size).toBe(types.length);
  expect(document.body.textContent).not.toContain('2 memories');
});

it('filters by legend type, switches directly between available types and clears on a second click', async () => {
  await show();
  await press('fact');
  expect(node('tea')).toBeNull();
  expect(node('harbor-trip')).toBeTruthy();
  await press('preference');
  expect(button('preference')?.getAttribute('aria-pressed')).toBe('true');
  expect(node('tea')).toBeTruthy();
  expect(node('harbor-trip')).toBeNull();
  await press('preference');
  expect(node('harbor-trip')).toBeTruthy();
  expect(node('tea')).toBeTruthy();
});

it('opens pending conflicts from the map controls even when no node is visible', async () => {
  await show({
    memoryMap: async () => ({ nodes: [], edges: [], pending: 1 }),
    memoryConflicts: async () => [
      {
        id: 'pending',
        key: 'tea',
        current: '**Green tea**',
        proposal: 'Use `mint` tea.',
        version: 2,
        reason: 'Contradiction',
        sources: [],
        createdAt: '2026-09-20T10:00:00Z',
      },
    ],
  });
  const label = 'Review pending memories (1)';
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await press(label);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  const review = document.querySelector('[role="dialog"]');
  expect(review?.getAttribute('aria-labelledby')).toBeTruthy();
  expect(review?.querySelector('section .markdown strong')?.textContent).toBe('Green tea');
  expect(review?.querySelector('section .markdown code')?.textContent).toBe('mint');
  expect(review?.querySelectorAll('section[aria-labelledby]')).toHaveLength(2);
  expect(button('Keep current')).toBeDefined();
  expect(button(label)).toBeUndefined();
  await press('Back to graph');
  expect(button(label)).toBeDefined();
});
