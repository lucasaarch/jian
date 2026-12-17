import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { GatewayEvent, GetGatewayCatalogResponse, ListAgentsResponse } from '@jian/protocol';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type {
  ConversationNotice,
  DesktopBridge,
  GatewayConnection,
  GatewayState,
} from '../../../shared/desktop';
import { GATEWAY_CACHE_HEADER } from '../../../shared/gateway-cache';
import { agentsQuery } from '../../queries/agents';
import { conversationMessagesQuery, conversationsQuery } from '../../queries/conversations';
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
  const catalogs = new Map<string, GetGatewayCatalogResponse>();
  const controllers = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const opens: Array<{ id: string; cursor: string | null }> = [];
  const closed: string[] = [];
  const reads: string[] = [];
  const notices: ConversationNotice[] = [];
  const noticeTarget = { agentId: 'same-agent', id: 'test-thread' };
  const threadPath = `/v1/llm/agents/${noticeTarget.agentId}/conversations`;
  const initialTitle = 'Write an update';
  const automaticTitle = 'Weekly status update';
  let title = initialTitle;
  let holdHistory = false;
  let refreshingHistory = false;
  let holdList = false;
  let staleListSignal: AbortSignal | undefined;
  let releaseHistory: () => void = () => {};
  const blockedHistory = new Promise<void>((resolve) => {
    releaseHistory = resolve;
  });
  let releaseList: () => void = () => {};
  const blockedList = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  const encoder = new TextEncoder();
  let changeConnections: (current: GatewayConnection[]) => void = () => {};
  let changeLocalState: (state: GatewayState) => void = () => {};
  const bridge: DesktopBridge = {
    pickChatFolders: async () => null,
    appVersion: async () => '1.0.0',
    appUpdateState: async () => ({ status: 'unsupported' }),
    checkForAppUpdates: async () => {},
    installAppUpdate: async () => {},
    onAppUpdateStateChange: () => () => {},
    preferences: async () => ({
      openAtLogin: null,
      notifyCompleted: false,
      notifyAttention: false,
      notificationsSupported: false,
    }),
    setPreference: async () => {
      throw new Error('Unexpected preference change');
    },
    showConversationNotice: async (notice) => {
      notices.push(notice);
    },
    onConversationNoticeClick: () => () => {},
    gatewayState: async () => 'starting',
    onGatewayStateChange: (listener) => {
      changeLocalState = listener;
      return () => {
        changeLocalState = () => {};
      };
    },
    restartGateway: async () => {},
    openLocalGatewayLogs: async () => {},
    listGateways: async () => connections,
    connectGateway: async () => {
      throw new Error('Unexpected connection request');
    },
    disconnectGateway: async (id) => {
      catalogs.delete(id);
    },
    clearGatewayCache: async (id) => {
      catalogs.delete(id);
    },
    onGatewaysChange: (listener) => {
      changeConnections = listener;
      return () => {
        changeConnections = () => {};
      };
    },
    openLink: async () => {},
    onTrackpadScrollPhase: () => () => {},
  };
  const emit = (id: string, event: GatewayEvent) => {
    controllers
      .get(id)
      ?.enqueue(encoder.encode(`id: ${event.cursor}\ndata: ${JSON.stringify(event)}\n\n`));
  };

  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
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
            emit(id, {
              type: 'change',
              cursor: '3',
              resource: 'conversations',
              action: 'updated',
              ...noticeTarget,
              notice: 'waiting',
            });
          }
          emit(id, { type: 'ready', cursor: cursor === '1' ? '3' : '0' });
        },
      });
      return Promise.resolve(
        new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
      );
    }
    const mode = request.headers.get(GATEWAY_CACHE_HEADER);
    if (mode === 'read') {
      const saved = catalogs.get(id);
      if (path === '/v1/catalog' && saved) {
        return Promise.resolve(
          request.method === 'HEAD' ? new Response(null) : Response.json(saved),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }

    reads.push(`${id}${path}`);
    switch (path) {
      case '/v1/catalog': {
        assert.equal(mode, 'warm');
        const name = names.get(id) ?? '';
        const items: GetGatewayCatalogResponse['agents']['items'] = [
          { id: 'same-agent', name, archived: false },
        ];
        if (id === 'local') {
          for (let index = 1; index < 200; index++) {
            items.push({
              id: `extra-${index}`,
              name: `Agent ${index}`,
              archived: false,
            });
          }
        }
        catalogs.set(id, {
          agents: { items, total: id === 'local' ? 205 : 1 },
          providers: { items: [], total: 0 },
        });
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      case '/v1/agents':
        return Promise.resolve(Response.json([agent(names.get(id) ?? '')]));
      case threadPath: {
        const snapshot = [{ id: noticeTarget.id, title, status: 'done', archived: false }];
        if (holdList) {
          holdList = false;
          staleListSignal = request.signal;
          return blockedList.then(() => Response.json(snapshot));
        }
        return Promise.resolve(Response.json(snapshot));
      }
      case `${threadPath}/${noticeTarget.id}`:
        if (holdHistory) {
          refreshingHistory = true;
          return blockedHistory.then(() => Response.json([]));
        }
        return Promise.resolve(Response.json([]));
      default:
        throw new Error(`Unexpected eager request for ${path}`);
    }
  });

  const stop = startGatewaySync(bridge, client);
  t.after(() => {
    releaseHistory();
    releaseList();
    stop();
    client.clear();
    useGatewaysStore.getState().setConnections([]);
    useWorkspaceStore.getState().selectAgent(null);
  });

  const catalog = (id: string) => catalogs.get(id)?.agents;
  await until(() => assert.equal(catalog('office')?.items[0]?.name, 'Ada Office'));
  assert.equal(
    opens.some(({ id }) => id === 'local'),
    false,
  );
  changeLocalState('ready');
  await until(() => {
    assert.equal(catalog('local')?.items[0]?.name, 'Ada Local');
    assert.equal(catalog('office')?.items[0]?.name, 'Ada Office');
  });

  assert.equal(useGatewaysStore.getState().gateways.get('local')?.hasCachedCatalog, true);
  assert.equal(useGatewaysStore.getState().gateways.get('office')?.hasCachedCatalog, true);
  assert.equal(
    Object.hasOwn(useGatewaysStore.getState().gateways.get('office') ?? {}, 'catalog'),
    false,
  );
  assert.equal(catalog('local')?.total, 205);
  assert.equal(catalog('local')?.items.length, 200);
  assert.equal(Object.hasOwn(catalog('local')?.items[0] ?? {}, 'instructions'), false);
  assert.deepEqual(new Set(reads), new Set(['local/v1/catalog', 'office/v1/catalog']));
  for (const { id } of connections) {
    const observer = new QueryObserver(client, agentsQuery(id));
    t.after(observer.subscribe(() => {}));
  }
  await until(() => {
    assert.equal(client.getQueryData(agentsQuery('local').queryKey)?.[0]?.name, 'Ada Local');
    assert.equal(client.getQueryData(agentsQuery('office').queryKey)?.[0]?.name, 'Ada Office');
  });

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
    { id: 'office', cursor: null },
    { id: 'local', cursor: null },
    { id: 'office', cursor: '1' },
  ]);
  useWorkspaceStore.getState().selectConversation({
    gatewayId: 'local',
    agentId: noticeTarget.agentId,
    conversationId: noticeTarget.id,
  });
  emit('office', {
    type: 'change',
    cursor: '4',
    resource: 'conversations',
    action: 'updated',
    ...noticeTarget,
    notice: 'completed',
  });
  await until(() =>
    assert.deepEqual(notices, [
      {
        gatewayId: 'office',
        agentId: noticeTarget.agentId,
        conversationId: noticeTarget.id,
        status: 'completed',
        viewing: false,
      },
    ]),
  );

  const threads = conversationsQuery('local', noticeTarget.agentId);
  const transcript = conversationMessagesQuery('local', noticeTarget.agentId, noticeTarget.id);
  t.after(new QueryObserver(client, threads).subscribe(() => {}));
  t.after(new QueryObserver(client, transcript).subscribe(() => {}));
  await until(() => {
    assert.equal(client.getQueryData(threads.queryKey)?.[0]?.title, initialTitle);
    assert.deepEqual(client.getQueryData(transcript.queryKey), []);
  });

  holdHistory = true;
  emit('local', {
    type: 'change',
    cursor: '2',
    resource: 'conversations',
    action: 'updated',
    ...noticeTarget,
  });
  await until(() => assert.equal(refreshingHistory, true));

  // An initial list read can start before the title update and finish after it.
  holdList = true;
  const staleList = client.resetQueries({ queryKey: threads.queryKey });
  await until(() => assert.ok(staleListSignal));
  assert.equal(client.getQueryData(threads.queryKey), undefined);
  title = automaticTitle;
  emit('local', {
    type: 'change',
    cursor: '3',
    resource: 'conversations',
    action: 'updated',
    ...noticeTarget,
  });
  await until(() => {
    assert.equal(staleListSignal?.aborted, true);
    assert.equal(client.getQueryData(threads.queryKey)?.[0]?.title, automaticTitle);
  });
  releaseList();
  await staleList;
  releaseHistory();

  useWorkspaceStore.getState().selectAgent({ gatewayId: 'office', agentId: 'same-agent' });
  await bridge.disconnectGateway('office');
  changeConnections(connections.slice(0, 1));
  assert.equal(useWorkspaceStore.getState().selection, null);
  assert.equal(client.getQueryData(agentsQuery('office').queryKey), undefined);
  assert.equal(catalog('office'), undefined);
  assert.equal(catalog('local')?.items[0]?.name, 'Still connected');
  assert.ok(closed.includes('office'));
});
