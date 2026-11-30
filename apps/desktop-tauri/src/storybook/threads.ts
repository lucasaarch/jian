import type {
  AccountModels,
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
import * as api from '../platform/threadsApi';
import { useChatStore } from '../stores/chatStore';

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
  mocked(api.readObjective).mockResolvedValue(null);
  mocked(api.listSchedules).mockResolvedValue({ items: [], nextCursor: null });
  mocked(listChannelAccounts).mockResolvedValue([]);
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
  mocked(api.postMessage).mockImplementation(async (_url, _id, text, clientKey) => ({
    ...message(90, 'member', text, { clientKey }),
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
