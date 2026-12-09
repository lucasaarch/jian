import { describe, expect, it } from 'vitest';
import { startTestHttpServer, trackHttpServer } from './helpers.js';

describe('GET /health', () => {
  const trackServer = trackHttpServer();

  it('returns the gateway health status', async () => {
    const started = await startTestHttpServer();
    trackServer(started.server);

    const response = await fetch(`${started.baseUrl}/health`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});
