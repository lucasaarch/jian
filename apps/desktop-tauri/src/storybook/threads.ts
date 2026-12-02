import type {
  AccountModels,
  AttachmentView,
  DeltaPayload,
  MessageView,
  RunStateView,
  RunView,
} from '@jian/protocol';
import { mocked } from 'storybook/test';
import {
  listChannelAccounts,
  readMe,
  readProactivity,
  saveProactivity,
} from '../platform/gatewayApi';
import { followThreads } from '../platform/gatewaySocket';
import { listMachines } from '../platform/machinesApi';
import { listAgentMcp, listMcpServers } from '../platform/mcpApi';
import { listMemories } from '../platform/memoriesApi';
import { listAgentSkills, listSkills } from '../platform/skillsApi';
import * as api from '../platform/threadsApi';
import { useChatStore } from '../stores/chatStore';

/** A small image. */
export const picture = (type = 'image/png') => {
  const bytes = atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  );
  return new File([Uint8Array.from(bytes, (char) => char.charCodeAt(0))], 'shot.png', { type });
};

/** An image with something in it, as one that was sent comes back. */
export const drawing = (width = 900, height = 560) =>
  new Promise<Blob>((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const pen = canvas.getContext('2d');
    if (!pen) return reject(new Error('nothing to draw with'));
    const sky = pen.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, '#2b1b5a');
    sky.addColorStop(0.6, '#e0637a');
    sky.addColorStop(1, '#ffb36b');
    pen.fillStyle = sky;
    pen.fillRect(0, 0, width, height);
    pen.fillStyle = '#ffe3a6';
    pen.beginPath();
    pen.arc(width / 2, height * 0.66, height * 0.16, 0, Math.PI * 2);
    pen.fill();
    pen.fillStyle = '#1b1238';
    pen.fillRect(0, height * 0.72, width, height);
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('not drawn'))), 'image/png');
  });

export const THREAD = 'thread-synthetic';
const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

export const message = (
  seq: number,
  kind: 'member' | 'agent' | 'system',
  text: string,
  extra: Partial<MessageView> = {},
): MessageView => ({
  id: `message-${seq}`,
  threadId: THREAD,
  seq,
  author: { kind, id: kind, label: null },
  parts: text ? [{ type: 'text', text }] : [],
  replyTo: null,
  clientKey: null,
  createdAt: at(seq * 10),
  editedAt: null,
  deleted: false,
  ...extra,
});

export const run = (state: RunStateView, extra: Partial<RunView> = {}): RunView => ({
  id: 'run-1',
  threadId: THREAD,
  agentId: 'agent-synthetic-1',
  state,
  steps: 0,
  tokens: 0,
  usedMachine: false,
  machineMs: 0,
  error: null,
  createdAt: at(15),
  updatedAt: at(15),
  finishedAt: null,
  ...extra,
});

/** An account in use, and what it offers. */
export const account = (...names: string[]): AccountModels => ({
  accountId: 'account-1',
  provider: 'anthropic',
  mode: 'subscription',
  label: 'Personal',
  error: null,
  models: names.map((name) => ({
    id: name.toLowerCase().replaceAll(' ', '-'),
    name,
    contextWindow: null,
    maxOutputTokens: null,
    inputModalities: [],
    outputModalities: [],
    reasoningEfforts: [],
    fast: false,
    line: null,
    lifecycle: null,
  })),
});

/** A gateway with one thread in it, whose events a story plays by hand. */
export function mockThreads(messages: MessageView[] = [], runs: RunView[] = []) {
  useChatStore.setState({
    connection: 'connecting',
    drafts: {},
    outbox: {},
    files: {},
    speech: {},
    voiced: {},
    doing: {},
    tasks: {},
  });
  let hear: (payload: DeltaPayload) => void = () => {};
  let connection: (state: 'live' | 'lost') => void = () => {};
  mocked(followThreads).mockImplementation((_url, listener) => {
    hear = listener.onDelta;
    connection = listener.onConnection;
    listener.onConnection('live');
    return () => {};
  });
  mocked(api.openHome).mockImplementation(async (_url, agentId) => ({
    id: agentId === 'agent-synthetic-1' ? THREAD : `${THREAD}-${agentId}`,
    seq: 1,
    kind: 'dm',
    title: null,
    createdBy: 'owner',
    origin: null,
    createdAt: at(0),
    lastMessageAt: null,
    parentThreadId: null,
    participants: [],
  }));
  mocked(api.readThreadSummary).mockRejectedValue(new Error('not found'));
  mocked(api.listSubagents).mockResolvedValue({ items: [] });
  mocked(api.stopSubagent).mockImplementation(async (_url, subagent) => ({
    ...subagent,
    state: 'stopped',
  }));
  mocked(api.readContext).mockResolvedValue({
    latest: null,
    totals: {
      calls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      costMicrousd: 0,
      unpricedCalls: 0,
    },
  });
  mocked(api.listSchedules).mockResolvedValue({ items: [], nextCursor: null });
  mocked(listChannelAccounts).mockResolvedValue([]);
  mocked(listMachines).mockResolvedValue([]);
  mocked(listMemories).mockResolvedValue({ items: [], nextCursor: null });
  mocked(listMcpServers).mockResolvedValue([]);
  mocked(listAgentMcp).mockResolvedValue({ items: [] });
  mocked(listSkills).mockResolvedValue({ items: [], limit: 60 });
  mocked(listAgentSkills).mockResolvedValue({ items: [] });
  mocked(readProactivity).mockResolvedValue({ mode: 'suggest' });
  mocked(saveProactivity).mockImplementation(async (_url, _id, { mode }) => ({ mode }));
  mocked(api.setThreadMachine).mockResolvedValue(null);
  mocked(api.listThreads).mockResolvedValue({ items: [], nextCursor: null });
  mocked(api.listCurrentRuns).mockResolvedValue({ items: [] });
  mocked(api.listMessages).mockImplementation(async (_url, id) => ({
    items: id === THREAD ? messages : [],
    nextCursor: null,
  }));
  mocked(api.listRuns).mockImplementation(async (_url, id) => ({
    items: id === THREAD ? runs : [],
  }));
  const sentFiles: AttachmentView[] = [];
  mocked(api.sendFile).mockImplementation(async (_url, _id, file) => {
    const kind = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('text/')
        ? 'text'
        : 'other';
    const sent = {
      id: `att-${sentFiles.length + 1}`,
      name: file.name,
      mime: file.type,
      size: file.size,
      kind,
    };
    sentFiles.push(sent);
    return sent;
  });
  mocked(api.dropFile).mockResolvedValue(null);
  mocked(api.readFile).mockImplementation(async () => drawing());
  mocked(api.postMessage).mockImplementation(async (_url, _id, text, clientKey, _agent, ids) => ({
    ...message(90, 'member', text, {
      clientKey,
      parts: [
        ...(text ? [{ type: 'text' as const, text }] : []),
        ...sentFiles
          .filter(({ id }) => ids?.includes(id))
          .map((file) => ({ type: 'file' as const, ...file })),
      ],
    }),
    run: run('queued', { createdAt: at(901), updatedAt: at(901) }),
  }));
  mocked(readMe).mockResolvedValue({
    tenant: 'tenant-synthetic',
    kind: 'owner',
    subject: null,
    accountId: null,
    actsAs: 'member',
    role: null,
    mustChangePassword: false,
  });
  const said = (id: string) => {
    const found = messages.find((one) => one.id === id);
    if (!found) throw new Error('there is no such message');
    return found;
  };
  mocked(api.editMessage).mockImplementation(async (_url, _id, id, text) => ({
    ...said(id),
    parts: [{ type: 'text', text }],
    editedAt: at(999),
  }));
  mocked(api.deleteMessage).mockImplementation(async (_url, _id, id) => ({
    ...said(id),
    parts: [],
    deleted: true,
  }));
  mocked(api.startRun).mockImplementation(async () =>
    run('queued', { createdAt: at(901), updatedAt: at(901) }),
  );
  mocked(api.stopRun).mockImplementation(async () =>
    run('stopped', { createdAt: at(901), updatedAt: at(990) }),
  );
  mocked(api.compactThread).mockResolvedValue(undefined);
  mocked(api.readAgentModel).mockResolvedValue({
    accountId: 'account-1',
    model: 'model-a',
    effort: null,
    fast: false,
  });
  mocked(api.saveAgentModel).mockImplementation(async (_url, _id, model) => ({ ...model }));
  mocked(api.listModels).mockResolvedValue({ accounts: [account('Model A', 'Claude Opus Next')] });
  return {
    hear: (payload: DeltaPayload) => hear(payload),
    connect: (state: 'live' | 'lost') => connection(state),
    api,
  };
}
