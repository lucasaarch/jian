import { describe, expect, it } from 'vitest';
import { startTestHttpServer, trackHttpServer } from './helpers.js';

describe('OpenAPI reference', () => {
  const trackServer = trackHttpServer();

  it('serves Scalar with route schemas and hides internal provisioning', async () => {
    const started = await startTestHttpServer({ mode: 'cloud' });
    trackServer(started.server);

    const reference = await fetch(`${started.baseUrl}/reference`);
    expect(reference.status).toBe(200);

    const response = await fetch(`${started.baseUrl}/reference/openapi.json`);
    expect(response.status).toBe(200);
    const document = (await response.json()) as {
      paths?: Record<string, Record<string, { summary?: string }>>;
    };
    expect(document.paths?.['/health']?.get?.summary).toBe('Check gateway health');
    expect(document.paths?.['/v1/agents']?.post?.summary).toBe('Create an agent');
    expect(document.paths?.['/v1/internal/tenants']).toBeUndefined();
  });
});
