import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LlmStreamEvent, StreamConversationData } from '@jian/protocol';
import { type LiveTurn, updateLiveTurn } from '../hooks/chat/liveTurn';
import { GatewayHttpError } from './errors';
import { llmApi } from './llm';

const agentId = '49b10fa3-3309-4630-9158-52a6a40d8072';
const conversation = {
  type: 'conversation',
  conversationId: '626ce656-7369-4753-ae4b-82bfb1013213',
} as const;
const finish = { type: 'finish', reason: 'stop' } as const;
const turn: StreamConversationData['body'] = {
  provider: 'openai',
  modelId: 'fictional-model',
  messages: [{ role: 'user', content: 'Write a short poem.' }],
};

function reply(...events: LlmStreamEvent[]) {
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

async function collect(events: AsyncIterable<LlmStreamEvent>) {
  const received: LlmStreamEvent[] = [];
  for await (const event of events) received.push(event);
  return received;
}

test('reuses the same request after a dropped stream and waits for the current turn to release', async ({
  mock,
}) => {
  const sent: string[] = [];
  const delegate = {
    type: 'tool-call',
    toolCallId: 'interrupted-call',
    toolName: 'delegate_analysis',
    input: {},
  } as const;
  const result = {
    type: 'tool-result',
    toolCallId: delegate.toolCallId,
    toolName: delegate.toolName,
    output: { summary: 'A short poem about the sea.' },
  } as const;
  const responses = [
    reply(conversation, { type: 'text-delta', text: 'Complete' }, delegate),
    Response.json({ error: 'The gateway replica is unavailable.' }, { status: 503 }),
    new Response(null, { status: 502 }),
    Response.json({ error: 'This conversation already has a running turn.' }, { status: 409 }),
    reply(
      conversation,
      { type: 'text-delta', text: 'Com' },
      { type: 'text-delta', text: 'plete' },
      delegate,
      result,
      { type: 'text-delta', text: ' answer' },
      finish,
    ),
  ];
  mock.method(globalThis, 'fetch', async (request: Request) => {
    assert.equal(request.method, 'POST');
    sent.push(await request.text());
    const response = responses.shift();
    assert.ok(response, 'Unexpected replay');
    return response;
  });

  const received: LlmStreamEvent[] = [];
  const answers: string[] = [];
  const prompt = { id: 'live-prompt', role: 'user', text: 'Write a short poem.' } as const;
  let live: LiveTurn = { messages: [prompt], segmentId: 'live-answer', answer: '', tools: [] };
  let reconnectStatus: string | undefined;
  for await (const event of llmApi.streamConversation('local', agentId, turn, undefined, () => {
    reconnectStatus = live.tools.find((tool) => tool.id === delegate.toolCallId)?.name;
    live = { ...live, reconnecting: true };
  })) {
    received.push(event);
    live = updateLiveTurn(live, event);
    answers.push(live.answer);
  }
  assert.deepEqual(received, [
    conversation,
    { type: 'text-delta', text: 'Complete' },
    delegate,
    conversation,
    { type: 'text-delta', text: 'Com' },
    { type: 'text-delta', text: 'plete' },
    delegate,
    result,
    { type: 'text-delta', text: ' answer' },
    finish,
  ]);
  assert.equal(sent.length, 5);
  assert.equal(new Set(sent).size, 1);
  const [firstRequest] = sent;
  assert.ok(firstRequest);
  const { requestId, ...body } = JSON.parse(firstRequest);
  assert.match(requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(body, turn);
  assert.equal(reconnectStatus, 'delegate_analysis');
  assert.deepEqual(answers, [
    '',
    'Complete',
    'Complete',
    'Complete',
    'Complete',
    'Complete',
    'Complete',
    'Complete',
    'Complete answer',
    'Complete answer',
  ]);
  assert.equal(live.reconnecting, false);
  assert.deepEqual(
    live.tools.map((tool) => tool.result?.output),
    [result.output],
  );
});

test('reconnects when Electron cannot reach the gateway before receiving any events', async ({
  mock,
}) => {
  const responses = [
    Response.json({ error: 'The gateway did not respond.' }, { status: 503 }),
    reply(conversation, finish),
  ];
  const fetch = mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift();
    assert.ok(response, 'Unexpected replay');
    return response;
  });
  assert.deepEqual(await collect(llmApi.streamConversation('local', agentId, turn)), [
    conversation,
    finish,
  ]);
  assert.equal(fetch.mock.callCount(), 2);
});

test('surfaces a rejected replay with the gateway status and message', async ({ mock }) => {
  const responses = [
    reply(conversation),
    Response.json(
      { error: 'A newer turn has already started in this conversation.' },
      { status: 409 },
    ),
  ];
  const fetch = mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift();
    assert.ok(response, 'Unexpected replay');
    return response;
  });

  await assert.rejects(
    collect(llmApi.streamConversation('local', agentId, turn)),
    (error: unknown) =>
      error instanceof GatewayHttpError &&
      error.status === 409 &&
      error.message === 'A newer turn has already started in this conversation.',
  );
  assert.equal(fetch.mock.callCount(), 2);
});

test('never starts another replay if the recovered stream also drops', async ({ mock }) => {
  const fetch = mock.method(globalThis, 'fetch', async () => reply(conversation));
  await assert.rejects(
    collect(llmApi.streamConversation('local', agentId, turn)),
    /closed the stream before the turn finished/,
  );
  assert.equal(fetch.mock.callCount(), 2);
});

test('honors Stop during the recovery wait', async ({ mock }) => {
  const fetch = mock.method(globalThis, 'fetch', async () => reply(conversation));
  const stop = new AbortController();
  const events = llmApi.streamConversation('local', agentId, turn, stop.signal);
  assert.equal((await events.next()).value?.type, 'conversation');
  const reading = events.next();
  setTimeout(() => stop.abort(), 10);
  await assert.rejects(reading, { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('keeps terminal gateway events without reconnecting', async ({ mock }) => {
  const failure = { type: 'error', error: 'The model provider rejected the request.' } as const;
  const fetch = mock.method(globalThis, 'fetch', async () => reply(conversation, failure));
  const received = await collect(llmApi.streamConversation('local', agentId, turn));
  assert.deepEqual(received, [conversation, failure]);
  assert.equal(fetch.mock.callCount(), 1);
});

test('shows a consumed steering message once across a reconnected stream', async ({ mock }) => {
  const steering = {
    type: 'steering',
    id: '6dc72294-79f6-4a91-b383-578a390b6d3b',
    text: 'Check the second draft.',
  } as const;
  const responses = [reply(conversation, steering), reply(conversation, steering, finish)];
  mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift();
    assert.ok(response, 'Unexpected request');
    return response;
  });

  let live: LiveTurn = { messages: [], segmentId: 'live-answer', answer: '', tools: [] };
  for await (const event of llmApi.streamConversation('local', agentId, turn, undefined, () => {
    live = { ...live, reconnecting: true };
  })) {
    live = updateLiveTurn(live, event);
  }
  assert.deepEqual(live.messages, [{ id: steering.id, role: 'user', text: steering.text }]);
});

test('follows a saved run by cursor and keeps each answer with its prompt', async ({ mock }) => {
  const runId = 'fe1903d5-3063-4eaf-83fc-f5d7a659f5af';
  const steering = {
    type: 'steering',
    id: '6dc72294-79f6-4a91-b383-578a390b6d3b',
    text: 'Check the second draft.',
    newSegment: true,
  } as const;
  function journal(firstId: number, ...events: LlmStreamEvent[]) {
    return new Response(
      events
        .map(
          (event, index) =>
            `id: ${firstId + index}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }

  const responses = [
    journal(1, conversation, { type: 'text-delta', text: 'First answer' }),
    journal(3, steering, { type: 'text-delta', text: 'Second answer' }, finish),
  ];
  const cursors: Array<string | null> = [];
  mock.method(globalThis, 'fetch', async (request: Request) => {
    assert.equal(request.method, 'GET');
    assert.ok(request.url.endsWith(`/turns/${runId}/events`));
    cursors.push(request.headers.get('last-event-id'));
    const response = responses.shift();
    assert.ok(response);
    return response;
  });

  let live: LiveTurn = { messages: [], segmentId: 'live-answer', answer: '', tools: [] };
  for await (const event of llmApi.followTurn(
    'local',
    agentId,
    runId,
    new AbortController().signal,
  )) {
    live = updateLiveTurn(live, event);
  }

  assert.deepEqual(cursors, [null, '2']);
  assert.deepEqual(
    live.messages.map((row) => row.role),
    ['assistant', 'user'],
  );
  assert.deepEqual(
    live.messages.map((row) => 'text' in row && row.text),
    ['First answer', steering.text],
  );
  assert.equal(live.answer, 'Second answer');
});
