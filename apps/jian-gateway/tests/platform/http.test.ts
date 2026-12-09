import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { JianHttpServer } from '../../src/platform/http/jian-http-server.js';

async function reservePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  await new Promise<void>((resolve, reject) => {
    listener.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

describe('Jian HTTP server', () => {
  let server: JianHttpServer | undefined;

  afterEach(async () => {
    await server?.stop('SIGTERM');
    server = undefined;
  });

  it('serves health and a Scalar reference backed by the OpenAPI route schema', async () => {
    const port = await reservePort();
    const config = {
      HOST: '127.0.0.1',
      PORT: port,
      DATABASE_URL: undefined,
      DATABASE_DIR: './data/postgres',
      DATABASE_PORT: 54321,
      LOG_LEVEL: 'silent',
    };
    server = new JianHttpServer({ config });

    await server.start();

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });

    const reference = await fetch(`http://127.0.0.1:${port}/reference`);
    expect(reference.status).toBe(200);

    const openApi = await fetch(`http://127.0.0.1:${port}/reference/openapi.json`);
    expect(openApi.status).toBe(200);
    const document = (await openApi.json()) as {
      paths?: Record<string, Record<string, { summary?: string }>>;
    };
    expect(document.paths?.['/health']?.get?.summary).toBe('Check gateway health');
  });
});
