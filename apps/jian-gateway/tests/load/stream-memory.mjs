import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay, setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const WORKERS = 8;
const WARMUP_SECONDS = 20;
const RECOVERY_SECONDS = 15;
const SAMPLE_SECONDS = 10;
const BODY = 'x'.repeat(16 * 1024);
const MODEL = 'simulated-model';

if (process.argv[2] === '--gateway') {
  await runGateway();
} else {
  const seconds = Number(process.argv[2] ?? 300);
  if (!Number.isSafeInteger(seconds) || seconds < 10)
    throw new Error('Provide a duration of at least 10 seconds.');
  await runLoad(seconds);
}

async function runGateway() {
  const [{ createJianContainer }, { config }, { sql }] = await Promise.all([
    import('../../dist/src/container.js'),
    import('../../dist/src/platform/config/config.js'),
    import('drizzle-orm'),
  ]);
  const container = createJianContainer(config);
  const gateway = container.resolve('jianGateway');
  let stopping;
  const stop = () => {
    stopping ??= gateway.stop('SIGTERM').finally(() => container.dispose());
    return stopping;
  };
  process.once('SIGTERM', () => {
    void stop().finally(() => process.disconnect?.());
  });
  await gateway.start();
  process.on('warning', ({ name, code }) => process.send?.({ kind: 'warning', name, code }));
  process.on('message', async ({ action, id, collect }) => {
    try {
      let result;
      if (action === 'sample') {
        if (collect) {
          global.gc();
          await setImmediate();
          global.gc();
        }
        result = {
          ...process.memoryUsage(),
          resources: process.getActiveResourcesInfo().reduce((counts, type) => {
            counts[type] = (counts[type] ?? 0) + 1;
            return counts;
          }, {}),
        };
      } else if (action === 'runs') {
        const db = container.resolve('database').db;
        result = (
          await db.execute(sql`SELECT status, count(*)::int AS count FROM runs GROUP BY status`)
        ).rows;
      } else if (action === 'stop') {
        await stop();
      }
      process.send?.({ id, result });
      if (action === 'stop') process.disconnect?.();
    } catch (error) {
      process.send?.({ id, error: String(error) });
    }
  });
  process.send?.({ kind: 'ready' });
}

function startProvider() {
  const metrics = { started: 0, finished: 0, cancelled: 0, active: 0, maxActive: 0 };
  const server = createServer(async (request, reply) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const latest = body.messages.at(-1);
      const requestedTool =
        Array.isArray(body.tools) && body.tools.length > 0 && latest.role !== 'tool';
      const id = `simulated-${++metrics.started}`;
      metrics.active += 1;
      metrics.maxActive = Math.max(metrics.maxActive, metrics.active);
      const abort = new AbortController();
      reply.once('close', () => {
        metrics.active -= 1;
        if (!reply.writableFinished) metrics.cancelled += 1;
        abort.abort();
      });
      reply.setHeader('content-type', 'text/event-stream');
      const write = async (delta, finishReason = null) => {
        const frame = {
          id,
          model: MODEL,
          created: 1,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
          ...(finishReason && {
            usage: { prompt_tokens: 50, completion_tokens: 50, total_tokens: 100 },
          }),
        };
        if (!reply.write(`data: ${JSON.stringify(frame)}\n\n`))
          await once(reply, 'drain', { signal: abort.signal });
      };
      if (requestedTool) {
        await write(
          {
            tool_calls: [
              {
                index: 0,
                id: `${id}-tool`,
                type: 'function',
                function: { name: 'text_length', arguments: '{"text":"Jian"}' },
              },
            ],
          },
          'tool_calls',
        );
      } else {
        for (let step = 0; step < 24; step += 1) {
          await write({ content: BODY });
          await delay(25, undefined, { signal: abort.signal });
        }
        await write({}, 'stop');
      }
      reply.end('data: [DONE]\n\n');
      metrics.finished += 1;
    } catch (error) {
      if (error.name !== 'AbortError' && error.code !== 'ECONNRESET') {
        console.error('Simulated provider error:', error);
        reply.destroy();
      }
    }
  });
  return { server, metrics };
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function reservePort() {
  const server = createTcpServer();
  const port = await listen(server);
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function runLoad(seconds) {
  const folder = await mkdtemp(join(tmpdir(), 'jian-stream-load-'));
  const { server: provider, metrics: upstream } = startProvider();
  let gateway;
  try {
    const upstreamPort = await listen(provider);
    const [httpPort, databasePort] = await Promise.all([reservePort(), reservePort()]);
    const env = {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(httpPort),
      TENANCY_MODE: 'local',
      DATABASE_DIR: folder,
      DATABASE_PORT: String(databasePort),
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      LOG_LEVEL: 'silent',
    };
    delete env.DATABASE_URL;
    delete env.NODE_OPTIONS;
    gateway = fork(fileURLToPath(import.meta.url), ['--gateway'], {
      env,
      execArgv: ['--expose-gc'],
    });
    const { rpc, warnings } = await gatewayClient(gateway);
    const url = `http://127.0.0.1:${httpPort}/v1`;
    const post = (path, body, signal = AbortSignal.timeout(10_000)) =>
      fetch(url + path, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
        signal,
      });
    await checkResponse(
      await post('/providers', {
        provider: 'openai-compatible',
        mode: 'api',
        label: 'Simulated provider',
        baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        credential: 'synthetic-load-test-key',
      }),
      201,
    );
    const { id } = await checkResponse(await post('/agents', { name: 'Load Test' }), 201);

    const stats = {
      attempts: 0,
      finished: 0,
      cancelled: 0,
      persistedFinished: 0,
      persistedCancelled: 0,
      rejected: 0,
      failed: 0,
      slow: 0,
      bytesRead: 0,
    };
    const base = `/llm/agents/${id}`;
    const start = performance.now();
    const warmupEnd = start + WARMUP_SECONDS * 1000;
    const loadEnd = warmupEnd + seconds * 1000;
    const load = Promise.all(
      Array.from({ length: WORKERS }, async () => {
        while (performance.now() < loadEnd) {
          const n = ++stats.attempts;
          try {
            await streamTurn(post, base, n, stats);
          } catch (error) {
            if (++stats.failed <= 5) console.error('Stream failed:', error);
          }
        }
      }),
    );
    const logSample = async (phase, collect = false) => {
      const memory = await rpc('sample', collect);
      console.log(
        JSON.stringify({
          phase,
          seconds: Math.round((performance.now() - start) / 1000),
          gc: collect,
          ...memory,
          stats,
          upstream,
        }),
      );
    };
    await logSample('initial', true);
    for (
      let checkpoint = SAMPLE_SECONDS;
      checkpoint <= WARMUP_SECONDS + seconds;
      checkpoint += SAMPLE_SECONDS
    ) {
      await delay(Math.max(0, start + checkpoint * 1000 - performance.now()));
      await logSample(checkpoint <= WARMUP_SECONDS ? 'warmup' : 'load', checkpoint % 30 === 0);
    }
    await load;
    await logSample('drained', true);
    await delay(RECOVERY_SECONDS * 1000);
    await logSample('recovered', true);
    const runs = await rpc('runs');
    const count = (status) => runs.find((run) => run.status === status)?.count ?? 0;
    console.log(JSON.stringify({ phase: 'summary', stats, upstream, runs, warnings }));
    if (
      stats.failed ||
      warnings.length ||
      upstream.active ||
      upstream.cancelled !== stats.cancelled ||
      count('running') !== 0 ||
      count('completed') !== stats.persistedFinished ||
      count('interrupted') !== stats.persistedCancelled
    )
      process.exitCode = 1;
    const exited = once(gateway, 'exit');
    await rpc('stop');
    await exited;
  } finally {
    if (gateway?.exitCode === null && gateway.signalCode === null) {
      const exit = once(gateway, 'exit');
      gateway.kill('SIGTERM');
      await exit;
    }
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    await rm(folder, { force: true, recursive: true });
  }
}

async function checkResponse(response, status) {
  if (response.status !== status)
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  return response.json();
}

async function streamTurn(post, base, n, stats) {
  const persisted = n % 3 === 0;
  const cancel = n % 2 === 0;
  const slow = n % 5 === 1;
  const abort = new AbortController();
  const response = await post(
    `${base}/${persisted ? 'conversations' : 'chat'}/stream`,
    {
      provider: 'openai-compatible',
      modelId: MODEL,
      messages: [{ role: 'user', content: 'Generate a simulated response.' }],
      ...(persisted && n % 9 === 0 ? { runtimeTools: ['text_length'] } : {}),
    },
    AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
  );
  if (response.status === 429) {
    stats.rejected += 1;
    await response.body.cancel();
    await delay(20);
    return;
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  if (slow) stats.slow += 1;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let deltas = 0;
  let finished = false;
  try {
    while (true) {
      if (slow) await delay(45);
      const { value, done } = await reader.read();
      if (done) break;
      stats.bytesRead += value.byteLength;
      text += decoder.decode(value, { stream: true });
      const lines = text.split('\n');
      text = lines.pop() ?? '';
      for (const line of lines) {
        if (line === 'event: text-delta') deltas += 1;
        if (line === 'event: finish') finished = true;
        if (line === 'event: error') throw new Error('SSE error event');
      }
      if (cancel && deltas >= 2 + (n % 6)) {
        abort.abort();
        stats.cancelled += 1;
        if (persisted) stats.persistedCancelled += 1;
        return;
      }
    }
    if (!finished || !deltas) throw new Error('SSE ended without text and a finish event');
    stats.finished += 1;
    if (persisted) stats.persistedFinished += 1;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function gatewayClient(child) {
  const warnings = [];
  const inflight = new Map();
  let requestId = 0;
  const ready = Promise.withResolvers();
  child.on('message', (message) => {
    if (message.kind === 'ready') ready.resolve();
    else if (message.kind === 'warning') warnings.push(message);
    else {
      const request = inflight.get(message.id);
      if (!request) return;
      inflight.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error));
      else request.resolve(message.result);
    }
  });
  child.once('exit', (code, signal) => {
    const error = new Error(`Gateway exited during the test: ${code ?? signal}`);
    ready.reject(error);
    for (const request of inflight.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    inflight.clear();
  });
  const startupTimeout = setTimeout(
    () => ready.reject(new Error('Gateway did not start in 30 seconds')),
    30_000,
  );
  try {
    await ready.promise;
  } finally {
    clearTimeout(startupTimeout);
  }
  return {
    warnings,
    rpc(action, collect = false) {
      return new Promise((resolve, reject) => {
        const id = ++requestId;
        const timer = setTimeout(() => {
          inflight.delete(id);
          reject(new Error(`Gateway command timed out: ${action}`));
        }, 15_000);
        inflight.set(id, { resolve, reject, timer });
        child.send({ action, id, collect });
      });
    },
  };
}
