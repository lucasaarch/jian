import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Run } from '@jian/contracts';
import type { Tool } from 'ai';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { remoteTools } from '../src/agent/remote-tools.js';
import { profileTools } from '../src/agent/tools.js';
import { confine, realFolders, withFolders } from '../src/agent/workspace.js';
import { createApp } from '../src/app.js';
import { readLastClient } from '../src/sessions/repository.js';
import { Sessions } from '../src/sessions/service.js';
import { type WebAccess, webResearchFor } from '../src/skills/builtin/web-research.js';
import { projects, remoteTasks } from '../src/storage/schema.js';
import { BrowserNotShowing, machineBrowser } from '../src/web/machine-browser.js';
import { WebSearch } from '../src/web/service.js';
import { testServices } from './helpers/services.js';

it('lets every agent use every machine, and runs a task through the worker', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const other = await services.profiles.createProfile({ name: 'Other', instructions: 'Help.' });
  const created = await services.remote.create({ name: 'MacBook' });

  expect(created.token).toHaveLength(43);

  // Two agents, one machine: each runs a command there, with nothing granted first.
  for (const [profile, text] of [
    [owner, 'hello'],
    [other, 'again'],
  ] as const) {
    const pending = services.remote.execute(profile.id, created.id, { command: `printf ${text}` });
    let polled: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
    for (let attempt = 0; attempt < 20 && !polled.task; attempt++) {
      polled = await services.remote.poll(created.id, `Bearer ${created.token}`, 'darwin-arm64');
      if (!polled.task) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(polled.task).toMatchObject({ kind: 'shell', command: `printf ${text}` });
    if (!polled.task) throw new Error('Worker did not receive the task');
    const taskId = polled.task.id;
    await services.remote.complete(created.id, taskId, `Bearer ${created.token}`, {
      taskId,
      exitCode: 0,
      stdout: text,
      stderr: '',
      timedOut: false,
    });
    await expect(pending).resolves.toMatchObject({ taskId, exitCode: 0, stdout: text });
  }

  await expect(
    services.remote.execute(owner.id, '00000000-0000-4000-8000-000000000000', {
      command: 'whoami',
    }),
  ).rejects.toMatchObject({ statusCode: 404 });
  await expect(services.remote.poll(created.id, 'Bearer invalid', undefined)).rejects.toMatchObject(
    { statusCode: 401 },
  );
  await services.remote.poll(created.id, `Bearer ${created.token}`, 'win32-x64');
  await expect(services.remote.list()).resolves.toMatchObject([
    { id: created.id, platform: 'win32-x64' },
  ]);
});

it('records the OS each worker reports, and keeps it when a later poll says nothing', async () => {
  const services = await testServices();
  const token = 'host-admin-token-for-test-1234567890-verysecret';
  const app = createApp({ ...services, token, logger: false });
  const owner = { authorization: `Bearer ${token}` };
  try {
    const created = await services.remote.create({ name: 'Studio' });
    expect(created).toMatchObject({ platform: 'unknown', system: null });
    const worker = { authorization: `Bearer ${created.token}` };
    const poll = (headers: Record<string, string>) =>
      app.inject({ url: `/v1/remote/worker/${created.id}/tasks/next`, headers });
    const listed = async () =>
      (await app.inject({ url: '/v1/remote/machines', headers: owner })).json()[0];

    await poll({ ...worker, 'x-jian-platform': 'darwin-arm64', 'x-jian-system': '  macOS 27.2 ' });
    expect(await listed()).toMatchObject({ platform: 'darwin-arm64', system: 'macOS 27.2' });

    // A worker from before it reported its system, or one sending a blank, changes nothing.
    await poll({ ...worker, 'x-jian-platform': 'darwin-arm64' });
    await poll({ ...worker, 'x-jian-system': '   ' });
    expect(await listed()).toMatchObject({ system: 'macOS 27.2' });

    // The worker's word is bounded before it is stored.
    await poll({ ...worker, 'x-jian-system': `Ubuntu ${'9'.repeat(300)}` });
    expect((await listed()).system).toHaveLength(100);
  } finally {
    await app.close();
  }
});

it('shows the OS and architecture its creator gave before the worker ever polls', async () => {
  const services = await testServices();
  const token = 'host-admin-token-for-test-1234567890-verysecret';
  const app = createApp({ ...services, token, logger: false });
  const headers = { authorization: `Bearer ${token}` };
  try {
    const created = await app.inject({
      method: 'POST',
      url: '/v1/remote/machines',
      headers,
      payload: { name: 'Work laptop', platform: 'win32-x64', system: 'Windows 11 (26100)' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      name: 'Work laptop',
      platform: 'win32-x64',
      system: 'Windows 11 (26100)',
      online: false,
    });
    const listed = await app.inject({ url: '/v1/remote/machines', headers });
    expect(listed.json()).toMatchObject([{ platform: 'win32-x64', system: 'Windows 11 (26100)' }]);

    // Only a name, as before: the machine is created and waits for its worker to say.
    const named = await app.inject({
      method: 'POST',
      url: '/v1/remote/machines',
      headers,
      payload: { name: 'Lab box' },
    });
    expect(named.json()).toMatchObject({ platform: 'unknown', system: null });

    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/remote/machines',
      headers,
      payload: { name: 'Bad', platform: 'beos-ppc' },
    });
    expect(invalid.statusCode).toBe(400);
  } finally {
    await app.close();
  }
});

it('shows a worker offline as soon as it says it is stopping', async () => {
  const services = await testServices();
  const created = await services.remote.create({ name: 'MacBook' });

  await services.remote.poll(created.id, `Bearer ${created.token}`, 'darwin-arm64');
  expect((await services.remote.list())[0]?.online).toBe(true);

  await expect(services.remote.disconnect(created.id, 'Bearer invalid')).rejects.toMatchObject({
    statusCode: 401,
  });
  await services.remote.disconnect(created.id, `Bearer ${created.token}`);
  expect((await services.remote.list())[0]?.online).toBe(false);

  // The next poll brings it back.
  await services.remote.poll(created.id, `Bearer ${created.token}`, 'darwin-arm64');
  expect((await services.remote.list())[0]?.online).toBe(true);
});

/** Runs `body` on a gateway stamped with `version`, as its image would be. */
async function onRelease<T>(version: string, body: () => Promise<T>): Promise<T> {
  const previous = process.env.JIAN_VERSION;
  process.env.JIAN_VERSION = version;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.JIAN_VERSION;
    else process.env.JIAN_VERSION = previous;
  }
}

/** Polls as the worker until it is handed a task. */
async function nextTask(
  remote: Awaited<ReturnType<typeof testServices>>['remote'],
  machine: { id: string; token: string },
  capabilities: string,
  version: string,
) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const polled = await remote.poll(
      machine.id,
      `Bearer ${machine.token}`,
      'darwin-arm64',
      capabilities,
      'unlocked',
      version,
    );
    if (polled.task) return polled.task;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('The worker was handed no task');
}

it('refuses agents a worker on another release, and hands that worker only its update', async () => {
  await onRelease('1.2.0', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
    const machine = await services.remote.create({ name: 'MacBook' });
    const capabilities = 'computer-macos-v1,update-npm';

    await services.remote.poll(
      machine.id,
      `Bearer ${machine.token}`,
      'darwin-arm64',
      capabilities,
      'unlocked',
      '1.1.4',
    );
    expect((await services.remote.list())[0]).toMatchObject({
      version: '1.1.4',
      outdated: true,
      updatable: true,
    });
    await expect(
      services.remote.execute(owner.id, machine.id, { command: 'whoami' }),
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('Update') });
    await expect(
      services.remote.executeComputer(owner.id, machine.id, { action: 'screenshot' }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const updating = services.remote.update(owner.id, machine.id);
    const task = await nextTask(services.remote, machine, capabilities, '1.1.4');
    expect(task).toMatchObject({ kind: 'update', update: { version: '1.2.0' } });
    await services.remote.complete(machine.id, task.id, `Bearer ${machine.token}`, {
      taskId: task.id,
      exitCode: 0,
      stdout: 'Updated Jian Remote from 1.1.4 to 1.2.0.',
      stderr: '',
      update: { from: '1.1.4', to: '1.2.0' },
    });
    await expect(updating).resolves.toEqual({
      ok: true,
      from: '1.1.4',
      to: '1.2.0',
      message: 'Updated Jian Remote from 1.1.4 to 1.2.0.',
    });

    // Back on the gateway's release, it serves agents again.
    await services.remote.poll(
      machine.id,
      `Bearer ${machine.token}`,
      'darwin-arm64',
      capabilities,
      'unlocked',
      '1.2.7',
    );
    expect((await services.remote.list())[0]?.outdated).toBe(false);
    const pending = services.remote.execute(owner.id, machine.id, { command: 'whoami' });
    const shell = await nextTask(services.remote, machine, capabilities, '1.2.7');
    expect(shell).toMatchObject({ kind: 'shell', command: 'whoami' });
    await services.remote.complete(machine.id, shell.id, `Bearer ${machine.token}`, {
      taskId: shell.id,
      exitCode: 0,
      stdout: 'maya',
      stderr: '',
    });
    await expect(pending).resolves.toMatchObject({ exitCode: 0, stdout: 'maya' });
  });
});

it('updates only a machine whose worker can update itself, and only while it is online', async () => {
  await onRelease('1.2.0', async () => {
    const services = await testServices();
    const machine = await services.remote.create({ name: 'Linux box' });

    await expect(services.remote.update(null, machine.id)).rejects.toMatchObject({
      statusCode: 503,
    });
    // Installed some other way: it does not offer update-npm.
    await services.remote.poll(
      machine.id,
      `Bearer ${machine.token}`,
      'linux-x64',
      '',
      'unknown',
      '1.1.0',
    );
    expect((await services.remote.list())[0]?.updatable).toBe(false);
    await expect(services.remote.update(null, machine.id)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('jian-remote update'),
    });
  });
});

it('lets only the owner update a machine from the panel, as a task of no agent', async () => {
  await onRelease('1.2.0', async () => {
    const services = await testServices();
    const machine = await services.remote.create({ name: 'MacBook' });
    const token = 'host-admin-token-for-test-1234567890-verysecret';
    const app = createApp({ ...services, token, logger: false });
    try {
      await services.remote.poll(
        machine.id,
        `Bearer ${machine.token}`,
        'darwin-arm64',
        'update-npm',
        'unlocked',
        '1.1.0',
      );
      const url = `/v1/remote/machines/${machine.id}/update`;
      expect((await app.inject({ method: 'POST', url })).statusCode).toBe(401);
      // The machine's own worker token is not the owner's.
      const asWorker = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${machine.token}` },
      });
      expect(asWorker.statusCode).toBe(401);

      const response = app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${token}` },
      });
      const task = await nextTask(services.remote, machine, 'update-npm', '1.1.0');
      await services.remote.complete(machine.id, task.id, `Bearer ${machine.token}`, {
        taskId: task.id,
        exitCode: 1,
        stdout: '',
        stderr: 'npm ERR! network unreachable',
      });
      const answered = await response;
      expect(answered.statusCode).toBe(200);
      expect(answered.json()).toEqual({
        ok: false,
        from: '1.1.0',
        to: null,
        message: 'npm ERR! network unreachable',
      });
    } finally {
      await app.close();
    }
  });
});

it('keeps a conversation bound to one machine from updating another', async () => {
  const services = await testServices();
  const updated: string[] = [];
  const remote = {
    list: async () => [],
    execute: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }),
    executeComputer: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }),
    update: async (_profile: string | null, machineId: string) => {
      updated.push(machineId);
      return { ok: true, from: '1.1.0', to: '1.2.0', message: 'Updated.' };
    },
  };
  const bound = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const run = { id: 'run', profileId: 'profile', sessionId: 'session' } as unknown as Run;
  const tools = remoteTools(run, remote as never, services.store, bound);
  const update = tools.update_remote_machine as Tool<{ machineId: string }>;
  const call = (machineId: string) =>
    update.execute?.({ machineId }, { toolCallId: 'call', messages: [], context: {} });

  await expect(call(other)).rejects.toMatchObject({ statusCode: 403 });
  await expect(call(bound)).resolves.toMatchObject({ ok: true });
  expect(updated).toEqual([bound]);
});

it('rotates the worker token and rejects the previous one', async () => {
  const services = await testServices();
  const created = await services.remote.create({ name: 'Rotate me' });
  const app = createApp({
    ...services,
    token: 'host-admin-token-for-test-1234567890-verysecret',
    logger: false,
  });
  try {
    const before = await app.inject({
      url: `/v1/remote/worker/${created.id}/tasks/next`,
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(before.statusCode).toBe(200);

    const rotated = await app.inject({
      method: 'POST',
      url: `/v1/remote/machines/${created.id}/rotate`,
      headers: { authorization: 'Bearer host-admin-token-for-test-1234567890-verysecret' },
    });
    expect(rotated.statusCode).toBe(200);
    const body = rotated.json() as { id: string; token: string; name: string };
    expect(body.id).toBe(created.id);
    expect(body.token).toHaveLength(43);
    expect(body.token).not.toBe(created.token);

    const stale = await app.inject({
      url: `/v1/remote/worker/${created.id}/tasks/next`,
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(stale.statusCode).toBe(401);

    const fresh = await app.inject({
      url: `/v1/remote/worker/${created.id}/tasks/next`,
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json()).toEqual({ task: null, forwards: [] });
  } finally {
    await app.close();
  }
});

it('authenticates the worker API with its machine token, not the gateway admin token', async () => {
  const services = await testServices();
  const created = await services.remote.create({ name: 'Worker test' });
  const app = createApp({
    ...services,
    token: 'host-admin-token-for-test-1234567890-verysecret',
    logger: false,
  });
  try {
    const denied = await app.inject({ url: `/v1/remote/worker/${created.id}/tasks/next` });
    expect(denied.statusCode).toBe(401);
    const accepted = await app.inject({
      url: `/v1/remote/worker/${created.id}/tasks/next`,
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ task: null, forwards: [] });
  } finally {
    await app.close();
  }
});

it('queues computer-use tasks when the worker advertises computer-macos-v1', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const created = await services.remote.create({ name: 'MacBook' });

  await services.remote.poll(
    created.id,
    `Bearer ${created.token}`,
    'darwin-arm64',
    'computer-macos-v1',
    'unlocked',
  );
  const listed = await services.remote.list();
  expect(listed[0]?.capabilities).toContain('computer-macos-v1');
  expect(listed[0]?.uiState).toBe('unlocked');
  expect(listed[0]?.online).toBe(true);

  const pending = services.remote.executeComputer(owner.id, created.id, {
    action: 'mouse_move',
    coordinate: [10, 20],
  });
  let polled: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
  for (let attempt = 0; attempt < 20 && !polled.task; attempt++) {
    polled = await services.remote.poll(
      created.id,
      `Bearer ${created.token}`,
      'darwin-arm64',
      'computer-macos-v1',
      'unlocked',
    );
    if (!polled.task) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(polled.task).toMatchObject({
    kind: 'computer',
    computer: { action: 'mouse_move', coordinate: [10, 20] },
  });
  if (!polled.task) throw new Error('Worker did not receive the computer task');
  const taskId = polled.task.id;
  await services.remote.complete(created.id, taskId, `Bearer ${created.token}`, {
    taskId,
    exitCode: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
    computer: { ok: true },
  });
  await expect(pending).resolves.toMatchObject({ taskId, exitCode: 0, computer: { ok: true } });
});

it('keeps a locked Mac online and still queues Computer Use and shell (no soft 409)', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const created = await services.remote.create({ name: 'Locked Mac' });

  await services.remote.poll(
    created.id,
    `Bearer ${created.token}`,
    'darwin-arm64',
    'computer-macos-v1',
    'locked',
  );
  const listed = await services.remote.list();
  expect(listed[0]).toMatchObject({ online: true, uiState: 'locked' });

  const click = services.remote.executeComputer(owner.id, created.id, {
    action: 'left_click',
    coordinate: [1, 1],
  });
  let polledClick: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
  for (let attempt = 0; attempt < 20 && !polledClick.task; attempt++) {
    polledClick = await services.remote.poll(
      created.id,
      `Bearer ${created.token}`,
      'darwin-arm64',
      'computer-macos-v1',
      'locked',
    );
    if (!polledClick.task) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(polledClick.task).toMatchObject({
    kind: 'computer',
    computer: { action: 'left_click', coordinate: [1, 1] },
  });
  if (!polledClick.task) throw new Error('Worker did not receive the click task');
  await services.remote.complete(created.id, polledClick.task.id, `Bearer ${created.token}`, {
    taskId: polledClick.task.id,
    exitCode: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
    computer: { ok: true },
  });
  await expect(click).resolves.toMatchObject({ exitCode: 0, computer: { ok: true } });

  const shell = services.remote.execute(owner.id, created.id, { command: 'printf ok' });
  let polled: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
  for (let attempt = 0; attempt < 20 && !polled.task; attempt++) {
    polled = await services.remote.poll(
      created.id,
      `Bearer ${created.token}`,
      'darwin-arm64',
      'computer-macos-v1',
      'locked',
    );
    if (!polled.task) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(polled.task).toMatchObject({ kind: 'shell', command: 'printf ok' });
  if (!polled.task) throw new Error('Worker did not receive the shell task');
  await services.remote.complete(created.id, polled.task.id, `Bearer ${created.token}`, {
    taskId: polled.task.id,
    exitCode: 0,
    stdout: 'ok',
    stderr: '',
    timedOut: false,
  });
  await expect(shell).resolves.toMatchObject({ exitCode: 0, stdout: 'ok' });
});

it('queues computer-use tasks for Linux workers advertising computer-linux-v1', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const created = await services.remote.create({ name: 'Desk Linux' });

  await services.remote.poll(
    created.id,
    `Bearer ${created.token}`,
    'linux-x64',
    'computer-linux-v1',
  );
  const pending = services.remote.executeComputer(owner.id, created.id, {
    action: 'screenshot',
  });
  let polled: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
  for (let attempt = 0; attempt < 20 && !polled.task; attempt++) {
    polled = await services.remote.poll(
      created.id,
      `Bearer ${created.token}`,
      'linux-x64',
      'computer-linux-v1',
    );
    if (!polled.task) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(polled.task).toMatchObject({ kind: 'computer', computer: { action: 'screenshot' } });
  if (!polled.task) throw new Error('Worker did not receive the computer task');
  const taskId = polled.task.id;
  await services.remote.complete(created.id, taskId, `Bearer ${created.token}`, {
    taskId,
    exitCode: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
    computer: { ok: true, widthPx: 100, heightPx: 80 },
  });
  await expect(pending).resolves.toMatchObject({ taskId, exitCode: 0, computer: { ok: true } });
});

it('queues computer-use tasks for Windows workers advertising computer-windows-v1', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const created = await services.remote.create({ name: 'Desk Win' });

  await services.remote.poll(
    created.id,
    `Bearer ${created.token}`,
    'win32-x64',
    'computer-windows-v1',
  );
  const pending = services.remote.executeComputer(owner.id, created.id, {
    action: 'left_click',
    coordinate: [5, 5],
  });
  let polled: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
  for (let attempt = 0; attempt < 20 && !polled.task; attempt++) {
    polled = await services.remote.poll(
      created.id,
      `Bearer ${created.token}`,
      'win32-x64',
      'computer-windows-v1',
    );
    if (!polled.task) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(polled.task).toMatchObject({
    kind: 'computer',
    computer: { action: 'left_click', coordinate: [5, 5] },
  });
  if (!polled.task) throw new Error('Worker did not receive the computer task');
  const taskId = polled.task.id;
  await services.remote.complete(created.id, taskId, `Bearer ${created.token}`, {
    taskId,
    exitCode: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
    computer: { ok: true },
  });
  await expect(pending).resolves.toMatchObject({ taskId, exitCode: 0, computer: { ok: true } });
});

it('accepts a large remote result that previously hit the default 256 KiB body limit', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const created = await services.remote.create({ name: 'Shot' });
  const pending = services.remote.execute(owner.id, created.id, { command: 'printf shot' });
  let polled: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
  for (let attempt = 0; attempt < 20 && !polled.task; attempt++) {
    polled = await services.remote.poll(created.id, `Bearer ${created.token}`, 'darwin-arm64');
    if (!polled.task) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (!polled.task) throw new Error('Worker did not receive the task');
  const taskId = polled.task.id;
  const stdout = 'A'.repeat(300_000);
  const app = createApp({
    ...services,
    token: 'host-admin-token-for-test-1234567890-verysecret',
    logger: false,
  });
  try {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/remote/worker/${created.id}/tasks/${taskId}/result`,
      headers: {
        authorization: `Bearer ${created.token}`,
        'content-type': 'application/json',
      },
      payload: { taskId, exitCode: 0, stdout, stderr: '', timedOut: false },
    });
    expect(response.statusCode).toBe(200);
    await expect(pending).resolves.toMatchObject({ taskId, exitCode: 0, stdout });
  } finally {
    await app.close();
  }
});

/** A worker that answers the next browser task as the given app would. */
const answersBrowser = async (
  services: Awaited<ReturnType<typeof testServices>>,
  machine: { id: string; token: string },
  browser: Record<string, unknown>,
) => {
  const headers = ['darwin-arm64', 'browser-v1'] as const;
  let polled: Awaited<ReturnType<typeof services.remote.poll>> = { task: null };
  for (let attempt = 0; attempt < 40 && !polled.task; attempt++) {
    polled = await services.remote.poll(machine.id, `Bearer ${machine.token}`, ...headers);
    if (!polled.task) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (!polled.task) throw new Error('Worker did not receive the browser task');
  await services.remote.complete(machine.id, polled.task.id, `Bearer ${machine.token}`, {
    taskId: polled.task.id,
    exitCode: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
    browser,
  });
  return polled.task;
};
const scope = {
  profileId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
};

it('finds only an online app for the browser, and only the machine a conversation aims at', async () => {
  const services = await testServices();
  const app = await services.remote.create({ name: 'Studio' });
  const cli = await services.remote.create({ name: 'Server' });
  await expect(services.remote.browserMachines()).resolves.toEqual([]);

  await services.remote.poll(cli.id, `Bearer ${cli.token}`, 'linux-x64', 'computer-linux-v1');
  await expect(services.remote.browserMachines()).resolves.toEqual([]);

  await services.remote.poll(app.id, `Bearer ${app.token}`, 'darwin-arm64', 'browser-v1');
  await expect(services.remote.browserMachines()).resolves.toEqual([
    { id: app.id, name: 'Studio' },
  ]);
  await expect(services.remote.browserMachines(cli.id)).resolves.toEqual([]);
});

it('drives the app’s browser through the machine, and keeps no page in the task’s row', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const app = await services.remote.create({ name: 'Studio' });
  await services.remote.poll(app.id, `Bearer ${app.token}`, 'darwin-arm64', 'browser-v1');
  const browser = machineBrowser(services.remote);
  const screenshot = Buffer.from('synthetic picture');

  const acting = browser.act(
    { action: 'read' } as never,
    { ...scope, profileId: owner.id },
    new AbortController().signal,
  );
  const task = await answersBrowser(services, app, {
    acted: {
      url: 'https://example.com/',
      title: 'Example',
      viewport: { width: 800, height: 600 },
      visible: true,
      screenshot: screenshot.toString('base64'),
    },
  });

  expect(task).toMatchObject({
    kind: 'browser',
    browser: { operation: 'act', profileId: owner.id, sessionId: scope.sessionId },
  });
  await expect(acting).resolves.toMatchObject({ url: 'https://example.com/', screenshot });
  const [row] = await services.store.db
    .select({ result: remoteTasks.result })
    .from(remoteTasks)
    .where(eq(remoteTasks.id, task.id));
  expect(row?.result).not.toHaveProperty('browser');
});

it('moves on from an app looking elsewhere, and says so when none is looking', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({ name: 'Owner', instructions: 'Help.' });
  const app = await services.remote.create({ name: 'Studio' });
  await services.remote.poll(app.id, `Bearer ${app.token}`, 'darwin-arm64', 'browser-v1');

  const acting = machineBrowser(services.remote).act(
    { action: 'read' } as never,
    { ...scope, profileId: owner.id },
    new AbortController().signal,
  );
  const refused = expect(acting).rejects.toBeInstanceOf(BrowserNotShowing);
  await answersBrowser(services, app, { notShowing: true });
  await refused;
});

it('offers browser_control on a server only once an app can be reached', async () => {
  const services = await testServices();
  const web = new WebSearch(
    services.store,
    undefined as never,
    fetch,
    machineBrowser(services.remote),
  );
  const run = { id: 'r', profileId: scope.profileId, sessionId: scope.sessionId } as Run;
  await expect(web.browserFor(true)).resolves.toBeNull();
  expect(web.tools(run, false, await web.browserFor(true))).not.toHaveProperty('browser_control');

  const app = await services.remote.create({ name: 'Studio' });
  await services.remote.poll(app.id, `Bearer ${app.token}`, 'darwin-arm64', 'browser-v1');

  expect(web.tools(run, false, await web.browserFor(true))).toHaveProperty('browser_control');
  // The same app, open and online, offers nothing to a conversation had anywhere else.
  await expect(web.browserFor(false)).resolves.toBeNull();
  expect(web.tools(run, false, await web.browserFor(false))).not.toHaveProperty('browser_control');
  // A browser that may be out of reach is never offered without having been looked for.
  expect(web.tools(run)).not.toHaveProperty('browser_control');
});

it('remembers whether the owner last wrote from the desktop app, whichever came last', async () => {
  const services = await testServices();
  const owner = await services.profiles.createProfile({
    name: 'Atlas',
    instructions: 'Help.',
    model: { provider: 'openai' as const, modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  } as never);
  const session = await services.sessions.createGatewaySession(owner.id, {});
  const token = 'synthetic-client-admin-token-32-chars';
  const app = createApp({ ...services, token, logger: false });
  const write = (requestKey: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: `/v1/profiles/${owner.id}/sessions/${session.id}/messages`,
      headers: { authorization: `Bearer ${token}`, ...headers },
      payload: { text: 'Hello', requestKey },
    });
  const last = () => readLastClient(services.store.db, owner.id, session.id);

  try {
    expect(await last()).toBeNull();
    await write('from-the-app', { 'x-jian-client': 'desktop' });
    expect(await last()).toBe('desktop');
    await write('from-the-web');
    expect(await last()).toBeNull();
    // Any other value is nobody: only the app's own word counts.
    await write('from-elsewhere', { 'x-jian-client': 'something' });
    expect(await last()).toBeNull();
  } finally {
    await app.close();
  }
});

it('never gives a subagent the browser, on a server or in a desktop app', async () => {
  const services = await testServices();
  const app = await services.remote.create({ name: 'Studio' });
  await services.remote.poll(app.id, `Bearer ${app.token}`, 'darwin-arm64', 'browser-v1');
  const run = { id: 'r', profileId: scope.profileId, sessionId: scope.sessionId } as Run;
  const subagent = { ...run, subagent: { parentRunId: 'p' } } as unknown as Run;

  // On a server it still studies pages, with the gateway's own Chromium.
  const server = new WebSearch(
    services.store,
    undefined as never,
    fetch,
    machineBrowser(services.remote),
  );
  const reached = await server.browserFor(true);
  expect(server.tools(run, false, reached)).toHaveProperty('browser_control');
  const served = server.tools(subagent, false, reached);
  expect(served).not.toHaveProperty('browser_control');
  expect(served.inspect_page).toMatchObject({ metadata: { nativeBrowser: false } });

  // A desktop app's gateway has no other browser, so there is nothing left to study pages with.
  const own = { act: async () => ({}), inspect: async () => ({}) } as never;
  const desktop = new WebSearch(services.store, undefined as never, fetch, own);
  expect(desktop.tools(run)).toHaveProperty('browser_control');
  expect(desktop.tools(run)).toHaveProperty('inspect_page');
  expect(desktop.tools(subagent)).not.toHaveProperty('browser_control');
  expect(desktop.tools(subagent)).not.toHaveProperty('inspect_page');
});

type Focus = { execute: (input: unknown) => Promise<unknown> };

describe('what each run is told it can do with the web', () => {
  const skill = (access: WebAccess) => webResearchFor(access).instructions;

  it('never sends a run after a browser it does not have', () => {
    const panel = skill({ browser: false, inspects: true, subagent: false });
    expect(panel).not.toContain('`browser_control`');
    expect(panel).not.toContain('reusePage');
    expect(panel).toContain('inspect_page');

    const inApp = skill({ browser: true, inspects: true, subagent: false });
    expect(inApp).toContain('`browser_control`');
    expect(inApp).toContain('reusePage');

    const onServer = skill({ browser: false, inspects: true, subagent: true });
    expect(onServer).not.toContain('`browser_control`');
    expect(onServer).toContain('`inspect_page`');

    const inLocalGateway = skill({ browser: false, inspects: false, subagent: true });
    expect(inLocalGateway).not.toContain('inspect_page');
    expect(inLocalGateway).not.toContain('browser_control');
    expect(inLocalGateway).toContain('agent that started you');
  });

  it('answers a shared artifact according to who is reading it', async () => {
    const services = await testServices();
    const own = { act: async () => ({}), inspect: async () => ({}) } as never;
    const desktop = new WebSearch(services.store, undefined as never, fetch, own);
    const artifact = 'https://claude.ai/artifact/atlas';
    const main = { id: 'r', profileId: scope.profileId, sessionId: scope.sessionId } as Run;
    const sub = { ...main, subagent: { parentRunId: 'p' } } as unknown as Run;

    const forMain = await desktop.read(artifact, 0, undefined, desktop.access(main));
    expect(forMain.text).toContain('inspect_page');

    const forSubagent = await desktop.read(artifact, 0, undefined, desktop.access(sub));
    expect(forSubagent.text).not.toContain('inspect_page');
    expect(forSubagent.text).toContain('agent that started you');
  });

  it('refuses to focus a browser the conversation does not have, instead of doing nothing', async () => {
    const services = await testServices();
    const focusInspector = vi.fn(async () => ({ ok: true }));
    const run = {
      id: 'r',
      profileId: scope.profileId,
      sessionId: scope.sessionId,
      profile: {},
    } as unknown as Run;
    const tools = (browser: boolean) =>
      profileTools(
        { ...services, work: { focusInspector } } as never,
        run,
        undefined,
        undefined,
        [],
        {
          browser,
          inspects: true,
          subagent: false,
        },
      );
    const focus = (browser: boolean, kind: string) =>
      (tools(browser).open_in_inspector as unknown as Focus).execute({ kind });

    await expect(focus(false, 'browser')).rejects.toMatchObject({ statusCode: 409 });
    expect(focusInspector).not.toHaveBeenCalled();
    await focus(true, 'browser');
    expect(focusInspector).toHaveBeenCalledOnce();
    expect(tools(false).open_in_inspector?.description).not.toContain('browser');
  });

  it('loads the skill for this run, and leaves an owner’s own of that name alone', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile({ name: 'Atlas', instructions: 'Help.' });
    const load = () => {
      const run = {
        id: 'r',
        profileId: owner.id,
        sessionId: scope.sessionId,
        profile: { capabilities: {} },
      } as unknown as Run;
      const execute = profileTools(services as never, run, undefined, undefined, [], {
        browser: false,
        inspects: false,
        subagent: true,
      }).load_skill?.execute as (input: { name: string }) => Promise<{ instructions: string }>;
      return execute({ name: 'web-research' });
    };

    expect((await load()).instructions).toContain('agent that started you');
    await services
      .skillLibrary(owner.id)
      .addImported([{ name: 'web-research', description: 'Mine', instructions: 'As I wrote it.' }]);
    expect((await load()).instructions).toBe('As I wrote it.');
  });
});

it('asks for approval only when the study reaches the owner’s computer', async () => {
  const services = await testServices();
  const inspected = { screenshot: new Uint8Array([1]), archive: new Uint8Array([2]), snapshot: {} };
  let watching = false;
  const inspect = vi.fn(async () => inspected);
  const browser = {
    reaches: async () => true,
    watching: async () => watching,
    act: vi.fn(),
    inspect,
  };
  const web = new WebSearch(services.store, undefined as never, fetch, browser as never);
  const run = { id: 'r', profileId: scope.profileId, sessionId: scope.sessionId } as Run;
  const tool = web.tools(run, false, browser as never).inspect_page as unknown as {
    actsHere: (input: unknown, callId: string) => Promise<boolean>;
  };

  await expect(tool.actsHere({ url: 'https://example.test' }, 'away')).resolves.toBe(false);
  // A page already open is only there, whoever is looking: the app answers for it.
  await expect(tool.actsHere({ reusePage: true }, 'reuse')).resolves.toBe(true);
  watching = true;
  await expect(tool.actsHere({ url: 'https://example.test' }, 'here')).resolves.toBe(true);
});

describe('what a chat works on', () => {
  const input = { name: 'Atlas', instructions: 'Help.' };
  const folder = '/synthetic/projects/atlas';
  const repository = async (
    services: Awaited<ReturnType<typeof testServices>>,
    profileId: string,
    name: string,
  ) => {
    const id = randomUUID();
    await services.store.db.insert(projects).values({
      id,
      profileId,
      name: `acme/${name}`,
      repositoryUrl: `https://github.com/acme/${name}`,
    });
    return { id };
  };

  it('keeps one repository as the project, and several apart', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile(input);
    const first = await repository(services, owner.id, 'atlas');
    const second = await repository(services, owner.id, 'harbor');

    const one = await services.sessions.createGatewaySession(owner.id, {
      projectIds: [first.id],
    });
    expect(one.projectId).toBe(first.id);
    expect(one.projectIds).toBeUndefined();

    const both = await services.sessions.createGatewaySession(owner.id, {
      projectIds: [first.id, second.id],
    });
    expect(both.projectId).toBeUndefined();
    const read = await services.sessions.session(owner.id, both.id);
    expect(read.projectIds).toEqual([first.id, second.id]);
  });

  it('refuses another agent’s repository among several', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile(input);
    const other = await services.profiles.createProfile({ ...input, name: 'Harbor' });
    const theirs = await repository(services, other.id, 'harbor');

    await expect(
      services.sessions.createGatewaySession(owner.id, { projectIds: [theirs.id] }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('takes a server’s folders only for a machine, never for its own disk', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile(input);
    const machine = await services.remote.create({ name: 'Studio' });

    await expect(
      services.sessions.createGatewaySession(owner.id, { folders: [folder] }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const session = await services.sessions.createGatewaySession(owner.id, {
      folders: [folder],
      remoteMachineId: machine.id,
    });
    expect((await services.sessions.session(owner.id, session.id)).folders).toEqual([folder]);
  });

  it('takes folders on a desktop app’s own gateway, and not mixed with repositories', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile(input);
    const local = new Sessions(services.store, services.profiles, Date.now, true);
    const project = await repository(services, owner.id, 'atlas');

    const session = await local.createGatewaySession(owner.id, { folders: [folder] });
    expect(session.folders).toEqual([folder]);
    await expect(
      local.createGatewaySession(owner.id, { folders: [folder], projectIds: [project.id] }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('takes the folders a Windows computer names, and still no relative ones', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile(input);
    const local = new Sessions(services.store, services.profiles, Date.now, true);
    const windows = ['C:\\Users\\ana\\atlas', 'D:/work/atlas'];

    const session = await local.createGatewaySession(owner.id, { folders: windows });
    expect((await local.session(owner.id, session.id)).folders).toEqual(windows);
    for (const relative of ['atlas', 'C:atlas', '.\\atlas']) {
      await expect(local.createGatewaySession(owner.id, { folders: [relative] })).rejects.toThrow();
    }
  });

  it('asks for a machine and repositories before a clone destination', async () => {
    const services = await testServices();
    const owner = await services.profiles.createProfile(input);

    await expect(
      services.sessions.createGatewaySession(owner.id, { cloneInto: folder }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('the folders a tool can reach', () => {
  it('reaches a chat’s folder only while its tool runs, and no further', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'jian-folder-'));
    const beside = mkdtempSync(join(tmpdir(), 'jian-beside-'));
    const [real] = await realFolders([folder]);

    try {
      await expect(confine(join(folder, 'notes.md'), 'write')).rejects.toThrow(/outside/);
      await expect(
        withFolders([real as string], () => confine(join(folder, 'notes.md'), 'write')),
      ).resolves.toContain('notes.md');
      await expect(
        withFolders([real as string], () => confine(join(beside, 'x'), 'read')),
      ).rejects.toThrow(/outside/);
      // A way out through a link in the folder is the link's target, which is not within reach.
      symlinkSync(beside, join(folder, 'out'));
      await expect(
        withFolders([real as string], () => confine(join(folder, 'out', 'x'), 'read')),
      ).rejects.toThrow(/outside/);
      // Over: the next call, for any conversation of this agent, has nothing open.
      await expect(confine(join(folder, 'notes.md'), 'read')).rejects.toThrow(/outside/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      rmSync(beside, { recursive: true, force: true });
    }
  });
});
