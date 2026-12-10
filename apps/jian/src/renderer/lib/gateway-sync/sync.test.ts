import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { GatewayEvent, ListAgentsResponse } from '@jian/protocol';
import { QueryClient } from '@tanstack/react-query';
import type { DesktopBridge, GatewayConnection } from '../../../shared/desktop';
import { agentsQuery } from '../../queries/agents';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { startGatewaySync } from './index';

const connections: GatewayConnection[] = [
  { id: 'local', name: 'Local', kind: 'local' },
  { id: 'office', name: 'Office', kind: 'remote', url: 'https://office.example.test' },
];

function agent(name: string): ListAgentsResponse[number] {
  return {
    id: 'same-agent',
    name,
    description: '',
    role: 'developer',
    instructions: 'Large instructions stay out of the catalog snapshot.',
    avatar: null,
    archived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

async function until(assertion: () => void) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await setTimeout(15);
  }
}

test('preloads bounded catalogs, routes updates by gateway, and resumes only the failed connection', async (t) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } },
  });
  const names = new Map([
    ['local', 'Ada Local'],
    ['office', 'Ada Office'],
  ]);
  const controllers = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const opens: Array<{ id: string; cursor: string | null }> = [];
  const closed: string[] = [];
  const reads: string[] = [];
  const encoder = new TextEncoder();
  let changeConnections: (current: GatewayConnection[]) => void = () => {};
  const bridge: DesktopBridge = {
    gatewayState: async () => 'ready',
    onGatewayStateChange: () => () => {},
    restartGateway: async () => {},
    listGateways: async () => connections,
    connectGateway: async () => {
      throw new Error('Unexpected connection request');
    },
    disconnectGateway: async () => {},
    onGatewaysChange: (listener) => {
      changeConnections = listener;
      return () => {
        changeConnections = () => {};
      };
    },
    openLink: async () => {},
  };
  const emit = (id: string, event: GatewayEvent) => {
    controllers
      .get(id)
      ?.enqueue(encoder.encode(`id: ${event.cursor}\ndata: ${JSON.stringify(event)}\n\n`));
  };

  t.mock.method(globalThis, 'fetch', (request: Request) => {
    const match = /^\/gateways\/([^/]+)(\/.*)$/.exec(new URL(request.url).pathname);
    const id = match?.[1] ?? '';
    const path = match?.[2] ?? '';
    assert.ok(names.has(id));
    if (path === '/v1/events') {
      const cursor = request.headers.get('last-event-id');
      opens.push({ id, cursor });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.set(id, controller);
          request.signal.addEventListener(
            'abort',
            () => {
              closed.push(id);
              controller.error(request.signal.reason);
            },
            { once: true },
          );
          if (cursor === '1') {
            emit(id, {
              type: 'change',
              cursor: '2',
              resource: 'agents',
              action: 'updated',
              id: 'same-agent',
            });
          }
          emit(id, { type: 'ready', cursor: cursor === '1' ? '2' : '0' });
        },
      });
      return Promise.resolve(
        new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
      );
    }
    reads.push(`${id}${path}`);
    switch (path) {
      case '/v1/catalog': {
        const name = names.get(id) ?? '';
        const items = [{ id: 'same-agent', name, role: 'developer', archived: false }];
        if (id === 'local') {
          for (let index = 1; index < 200; index++) {
            items.push({
              id: `extra-${index}`,
              name: `Agent ${index}`,
              role: 'developer',
              archived: false,
            });
          }
        }
        return Promise.resolve(
          Response.json({
            agents: { items, total: id === 'local' ? 205 : 1 },
            providers: { items: [], total: 0 },
          }),
        );
      }
      case '/v1/agents':
        return Promise.resolve(Response.json([agent(names.get(id) ?? '')]));
      default:
        throw new Error(`Unexpected eager request for ${path}`);
    }
  });

  const stop = startGatewaySync(bridge, client);
  t.after(() => {
    stop();
    client.clear();
    useGatewaysStore.getState().setConnections([]);
    useWorkspaceStore.getState().selectAgent(null);
  });

  const catalog = (id: string) => useGatewaysStore.getState().gateways.get(id)?.catalog?.agents;
  await until(() => {
    assert.equal(catalog('local')?.items[0]?.name, 'Ada Local');
    assert.equal(catalog('office')?.items[0]?.name, 'Ada Office');
  });

  assert.equal(catalog('local')?.total, 205);
  assert.equal(catalog('local')?.items.length, 200);
  assert.equal(Object.hasOwn(catalog('local')?.items[0] ?? {}, 'instructions'), false);
  assert.deepEqual(new Set(reads), new Set(['local/v1/catalog', 'office/v1/catalog']));
  await Promise.all(connections.map(({ id }) => client.fetchQuery(agentsQuery(id))));

  names.set('office', 'Edited on Office');
  emit('office', {
    type: 'change',
    cursor: '1',
    resource: 'agents',
    action: 'updated',
    id: 'same-agent',
  });
  await until(() => assert.equal(catalog('office')?.items[0]?.name, 'Edited on Office'));
  assert.equal(client.getQueryData(agentsQuery('local').queryKey)?.[0]?.name, 'Ada Local');

  controllers.get('office')?.error(new Error('Office disconnected'));
  await until(() =>
    assert.equal(useGatewaysStore.getState().gateways.get('office')?.status, 'offline'),
  );
  assert.equal(catalog('office')?.items[0]?.name, 'Edited on Office');
  names.set('office', 'Edited while offline');
  names.set('local', 'Still connected');
  emit('local', {
    type: 'change',
    cursor: '1',
    resource: 'agents',
    action: 'updated',
    id: 'same-agent',
  });

  await until(() => assert.equal(catalog('local')?.items[0]?.name, 'Still connected'));
  await until(() => assert.equal(catalog('office')?.items[0]?.name, 'Edited while offline'));
  assert.deepEqual(opens, [
    { id: 'local', cursor: null },
    { id: 'office', cursor: null },
    { id: 'office', cursor: '1' },
  ]);

  useWorkspaceStore.getState().selectAgent({ gatewayId: 'office', agentId: 'same-agent' });
  changeConnections(connections.slice(0, 1));
  assert.equal(useWorkspaceStore.getState().selection, null);
  assert.equal(client.getQueryData(agentsQuery('office').queryKey), undefined);
  assert.equal(catalog('office'), undefined);
  assert.equal(catalog('local')?.items[0]?.name, 'Still connected');
  assert.ok(closed.includes('office'));
});
