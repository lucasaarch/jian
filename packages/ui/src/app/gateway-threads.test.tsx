import { onlineManager } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { profile } from '../test/fixtures';
import { GatewayThreads, type ThreadGateway } from './gateway-threads';

const gateway = (id: string, name: string, available: boolean): ThreadGateway => ({
  id,
  name,
  available,
  status: available ? 'Connected' : 'Not answering',
  connection: { origin: `https://${id}.example.test`, headers: {}, credentials: 'same-origin' },
});

it('keeps gateway identity on threads with the same agent and thread IDs', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const open = vi.fn();
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const local = url.hostname.startsWith('local-index');
    if (url.pathname === '/v1/profiles') {
      return Response.json([
        { ...profile, id: 'agent', name: local ? 'Local agent' : 'Remote agent' },
      ]);
    }
    if (url.pathname.endsWith('/activities')) {
      return Response.json(
        local
          ? []
          : [
              {
                sessionId: 'same-thread',
                status: 'running',
                progress: { phase: 'tool', tool: 'web_search' },
              },
            ],
      );
    }
    if (url.pathname.endsWith('/contacts')) {
      return Response.json([
        { sessionId: 'same-thread', profileId: 'agent', displayName: 'Morgan' },
      ]);
    }
    return Response.json([
      {
        id: 'same-thread',
        profileId: 'agent',
        pinned: !local,
        channel: local ? 'gateway' : 'whatsapp',
        title: local ? 'Local thread' : 'WhatsApp · 123456@lid',
        createdAt: '2026-12-20T00:00:00Z',
        updatedAt: '2026-12-20T00:00:00Z',
      },
    ]);
  });
  vi.stubGlobal('fetch', fetcher);
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);

  const render = (localAvailable: boolean) =>
    act(async () =>
      root.render(
        <GatewayThreads
          gateways={[
            gateway('local-index', 'This computer', localAvailable),
            gateway('remote-index', 'Office', true),
          ]}
          activeGatewayId="local-index"
          open={open}
        />,
      ),
    );
  const press = async (name: string) => {
    const button = await vi.waitFor(async () => {
      await act(async () => {});
      const match = [...container.querySelectorAll('button')].find(
        (item) =>
          item.getAttribute('aria-label') === name ||
          item.textContent?.trim() === name ||
          [...item.querySelectorAll('span')].some((text) => text.textContent?.trim() === name),
      );
      if (!match) throw new Error(`Button missing: ${name}`);
      return match;
    });
    await act(async () => button.click());
  };

  try {
    await render(true);
    await press('Threads for Local agent');
    await press('Threads for Remote agent');
    const remoteAgent = container.querySelector<HTMLButtonElement>(
      'button[title="Remote agent · Office"]',
    );
    expect(remoteAgent).not.toBeNull();
    await press('Actions for Remote agent');
    const action = await vi.waitFor(() => {
      const item = document.querySelector<HTMLElement>('[role="menuitem"]');
      if (!item) throw new Error('Agent actions menu did not open');
      return item;
    });
    expect(action.closest('[data-align]')?.getAttribute('data-align')).toBe('start');
    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search agent actions"]',
    );
    if (!search) throw new Error('Missing agent search');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        search,
        'mem',
      );
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(
      [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    ).toEqual(['Memories']);
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    for (const [label, page] of [
      ['Edit', 'settings'],
      ['Skills', 'skills'],
      ['Memories', 'memories'],
      ['Channels', 'channels'],
      ['Contacts', 'contacts'],
    ] as const) {
      await act(async () => {
        remoteAgent?.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
        );
      });
      const entry = await vi.waitFor(() => {
        const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (candidate) => candidate.textContent?.trim() === label,
        );
        if (!item) throw new Error(`${label} is missing from the agent context menu`);
        return item;
      });
      expect(entry.closest('[data-side]')?.getAttribute('data-side')).toBe('right');
      await act(async () => entry.click());
      expect(open).toHaveBeenLastCalledWith({
        gatewayId: 'remote-index',
        profileId: 'agent',
        page,
      });
    }
    await press('Remote agent');
    expect(open).toHaveBeenLastCalledWith({
      gatewayId: 'remote-index',
      profileId: 'agent',
      page: 'agent',
    });
    open.mockClear();
    await press('Local thread');
    await press('Morgan');
    const pins = container.querySelectorAll('[aria-label="Pinned"]');
    expect(pins).toHaveLength(1);
    expect(pins[0]?.closest('button')?.querySelector('time')).toBeNull();
    expect(pins[0]?.closest('button')?.textContent).toContain('Morgan');
    await vi.waitFor(() => {
      expect(container.querySelector('[role="img"][aria-label="Running"]')).not.toBeNull();
      expect(container.querySelector('.shiny-text')?.textContent).toBe('Searching the web');
    });
    expect(open.mock.calls).toEqual([
      [{ gatewayId: 'local-index', profileId: 'agent', sessionId: 'same-thread' }],
      [{ gatewayId: 'remote-index', profileId: 'agent', sessionId: 'same-thread' }],
    ]);

    await render(false);
    expect(container.textContent).toContain('Local thread');
    expect(container.textContent).toContain('Morgan');
    expect(container.textContent).not.toContain('@lid');
    expect(container.querySelector('[role="img"][aria-label="Not answering"]')).not.toBeNull();
    await press('New agent on Office');
    expect(open).toHaveBeenLastCalledWith({ gatewayId: 'remote-index', page: 'create' });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    onlineManager.setOnline(wasOnline);
    vi.unstubAllGlobals();
  }
});
