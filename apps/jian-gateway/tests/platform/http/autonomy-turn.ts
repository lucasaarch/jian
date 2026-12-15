import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { Control, ControlAction, ControlRequest } from '../../../src/core/autonomy/store.js';
import type {
  ChatContentPart,
  ChatMessage,
  LlmEvent,
  ProviderModelGateway,
} from '../../../src/core/llm/ports.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

const rule = 'Include the growing season in planting plans.';
const goal = 'Verify a two-bed layout for the greenhouse.';
const steering = 'Leave a clear path to the east door.';
const workerReport = 'Both beds fit without blocking the east door.';
const finished = 'The two-bed layout is verified.';
const approvedName = 'greenhouse-layout';
const deniedName = 'unused-greenhouse-draft';

function hasText(messages: ChatMessage[], text: string, role?: ChatMessage['role']) {
  return messages.some(
    (message) =>
      (!role || message.role === role) &&
      (typeof message.content === 'string'
        ? message.content.includes(text)
        : message.content.some((part) => part.type === 'text' && part.text.includes(text))),
  );
}

function reply(text: string): LlmEvent[] {
  return [
    { type: 'text-delta', text },
    { type: 'finish', reason: 'stop' },
  ];
}

function call(toolCallId: string, toolName: string, input: unknown): LlmEvent[] {
  return [
    { type: 'tool-call', toolCallId, toolName, input },
    { type: 'finish', reason: 'tool-calls' },
  ];
}

function draft(name: string) {
  return {
    action: 'create',
    markdown: `---\nname: ${name}\ndescription: Use for greenhouse layouts.\n---\n\nLeave a clear path.`,
  };
}

function modelResponse(messages: ChatMessage[]): LlmEvent[] {
  if (hasText(messages, 'Write a short title for a conversation', 'system'))
    return reply('Greenhouse layout');
  if (hasText(messages, 'Verify the available greenhouse floor space.', 'user'))
    return reply(workerReport);

  const results = messages.flatMap((message) =>
    message.role === 'tool' && Array.isArray(message.content)
      ? message.content.filter(
          (part): part is Extract<ChatContentPart, { type: 'tool-result' }> =>
            part.type === 'tool-result',
        )
      : [],
  );
  const result = (id: string) => results.find(({ toolCallId }) => toolCallId === id);
  if (hasText(messages, 'Check the planting preference.', 'user')) {
    expect(hasText(messages, rule, 'system')).toBe(true);
    return reply('Preference applied.');
  }
  if (hasText(messages, 'Update my planting preference.', 'user')) {
    const read = result('read-rules');
    if (!read) return call('read-rules', 'read_instructions', {});
    const { version } = read.output as { version: number };
    const write = result('update-rules');
    if (!write)
      return call('update-rules', 'update_instructions', {
        action: 'append',
        match: ' ',
        text: rule,
        expectedVersion: version,
      });
    expect(write.output).toMatchObject({ saved: true });
    return reply('Preference saved.');
  }
  if (!result('goal')) return call('goal', 'set_session_objective', { text: goal });
  expect(result('goal')?.output).toMatchObject({ objective: { text: goal, status: 'active' } });
  const answer = result('question');
  if (!answer)
    return call('question', 'ask_user', { question: 'How many beds?', options: ['One', 'Two'] });
  expect(answer.output).toEqual({ answer: 'Two' });
  expect(hasText(messages, steering, 'user')).toBe(true);
  if (!result('denied')) return call('denied', 'workspace_skills', draft(deniedName));
  expect(result('denied')?.isError).toBe(true);
  if (!result('approved')) return call('approved', 'workspace_skills', draft(approvedName));
  expect(result('approved')?.output).toMatchObject({ name: approvedName });
  if (!hasText(messages, 'Continue working.', 'user'))
    return reply('The layout needs a floor-space check.');
  const worker = result('worker');
  if (!worker)
    return call('worker', 'spawn_subagent', {
      brief: 'Verify the available greenhouse floor space.',
    });
  const waited = result('wait');
  if (!waited) {
    expect(worker.output).toMatchObject({ id: expect.any(String) });
    return call('wait', 'wait_subagent', { id: (worker.output as { id: string }).id });
  }
  expect(waited.output).toMatchObject({ worker: { status: 'completed', result: workerReport } });
  if (!result('complete'))
    return call('complete', 'complete_session_objective', { note: workerReport });
  expect(result('complete')?.output).toMatchObject({ objective: { status: 'completed' } });
  return reply(finished);
}

async function* readSse(response: Response): AsyncGenerator<LlmEvent> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The response did not include a stream.');
  const decoder = new TextDecoder();
  let buffered = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const lines = (buffered + decoder.decode(value, { stream: true })).split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('data: ')) yield JSON.parse(line.slice(6)) as LlmEvent;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function expectAutonomyTurn(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-autonomy-provisioning-token',
  });
  container.register('database', asValue(database));
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      listModels: async () => [],
      async complete() {
        throw new Error('The fixture expects streaming.');
      },
      async *stream(input) {
        const response = modelResponse(input.messages);
        for (const event of response) {
          if (event.type === 'tool-call')
            expect(input.tools?.map(({ name }) => name)).toContain(event.toolName);
          yield event;
        }
      },
    }),
  );

  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute(`autonomy${randomUUID().slice(0, 8)}`);
  const other = await provision.execute(`autonomy${randomUUID().slice(0, 8)}`);
  const server = container.resolve<JianHttpServer>('httpServer');
  const request = (path: string, token?: string, body?: unknown) =>
    fetch(`${server.address}/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });

  let stream: AsyncGenerator<LlmEvent> | undefined;
  try {
    await server.start();
    const agents = await request('/agents', owner.token);
    expect(agents.status).toBe(200);
    const [agent] = (await agents.json()) as { id: string }[];
    if (!agent) throw new Error('The owner has no starter agent.');
    const conversations = `/llm/agents/${agent.id}/conversations`;
    const turn = {
      provider: 'openai-compatible',
      modelId: 'synthetic-autonomy',
      requestId: randomUUID(),
      messages: [{ role: 'user', content: '/objective Plan the greenhouse layout.' }],
    };
    const override = await request(`${conversations}/stream`, owner.token, {
      ...turn,
      objective: goal,
    });
    expect(override.status).toBe(400);
    const response = await request(`${conversations}/stream`, owner.token, turn);
    expect(response.status).toBe(200);
    stream = readSse(response);
    const first = await stream.next();
    if (first.done || first.value.type !== 'conversation')
      throw new Error('The stream did not identify its saved conversation.');
    const { conversationId } = first.value;
    const controlPath = `/agents/${agent.id}/conversations/${conversationId}/control`;
    const control = async (): Promise<Control> => {
      const current = await request(controlPath, owner.token);
      expect(current.status).toBe(200);
      return current.json() as Promise<Control>;
    };
    const update = (action: ControlAction, token = owner.token) =>
      request(controlPath, token, action);
    const pending = async (
      kind: ControlRequest['kind'],
      priorId?: string,
    ): Promise<ControlRequest> => {
      let found: ControlRequest | undefined;
      await expect
        .poll(
          async () => {
            found = (await control()).requests.find(
              (entry) => entry.kind === kind && entry.id !== priorId,
            );
            return found;
          },
          { timeout: 3000 },
        )
        .toBeDefined();
      if (!found) throw new Error('The stream did not create the pending request.');
      return found;
    };
    const question = await pending('question');
    const state = await control();
    expect(state).toMatchObject({
      protection: 'auto',
      objective: { text: goal, status: 'active' },
    });
    if (!state.runId) throw new Error('The conversation has no active run.');

    expect(question).toMatchObject({ prompt: 'How many beds?', options: ['One', 'Two'] });
    const steeringId = randomUUID();
    expect(
      (await update({ action: 'steer', runId: state.runId, id: steeringId, text: steering }))
        .status,
    ).toBe(200);
    expect((await update({ action: 'answer', id: question.id, answer: 'Two' })).status).toBe(200);

    const denial = await pending('approval');
    expect(
      (await request(controlPath, undefined, { action: 'approve', id: denial.id, approved: true }))
        .status,
    ).toBe(401);
    expect(
      (await update({ action: 'approve', id: denial.id, approved: true }, other.token)).status,
    ).toBe(404);
    expect((await control()).requests).toContainEqual(denial);
    expect((await update({ action: 'approve', id: denial.id, approved: false })).status).toBe(200);
    const approval = await pending('approval', denial.id);
    expect((await update({ action: 'approve', id: approval.id, approved: true })).status).toBe(200);

    const events: LlmEvent[] = [];
    for (let next = await stream.next(); !next.done; next = await stream.next())
      events.push(next.value);
    expect(events).toEqual(
      expect.arrayContaining([
        { type: 'steering', id: steeringId, text: steering },
        { type: 'text-delta', text: finished },
        { type: 'finish', reason: 'stop' },
      ]),
    );
    await expect(control()).resolves.toMatchObject({
      runId: null,
      steering: [],
      requests: [],
      workers: [{ status: 'completed', result: workerReport }],
      objective: { text: goal, status: 'completed', note: workerReport, continuations: 1 },
    });
    const history = await request(`${conversations}/${conversationId}`, owner.token);
    const saved = (await history.json()) as ChatMessage[];
    expect(history.status).toBe(200);
    expect(
      saved.filter(({ role, content }) => role === 'user' && content === steering),
    ).toHaveLength(1);
    expect(hasText(saved, finished, 'assistant')).toBe(true);
    expect(hasText(saved, 'Continue working.', 'user')).toBe(false);

    const followUp = (content: string) =>
      request(`${conversations}/stream`, owner.token, {
        ...turn,
        requestId: randomUUID(),
        conversationId,
        messages: [{ role: 'user', content }],
      });
    const edit = await followUp('Update my planting preference.');
    expect(edit.status).toBe(200);
    const review = await pending('approval');
    expect(review.prompt).toContain(rule);
    const profile = async () => (await request(`/agents/${agent.id}`, owner.token)).json();
    expect(await profile()).toMatchObject({ instructions: '' });
    expect((await update({ action: 'approve', id: review.id, approved: true })).status).toBe(200);
    await edit.text();
    expect(await profile()).toMatchObject({ instructions: rule });
    const next = await followUp('Check the planting preference.');
    expect(await next.text()).toContain('Preference applied.');

    const skills = await request('/workspace/skills', owner.token, { action: 'list' });
    expect(skills.status).toBe(200);
    const library = (await skills.json()) as { skills: { name: string }[] };
    expect(library.skills.map(({ name }) => name)).toContain(approvedName);
    expect(library.skills.map(({ name }) => name)).not.toContain(deniedName);
  } finally {
    await stream?.return(undefined);
    await server.stop('SIGTERM');
    await container.dispose();
  }
}
