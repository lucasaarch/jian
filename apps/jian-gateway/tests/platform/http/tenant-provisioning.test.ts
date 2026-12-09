import { describe, expect, it } from 'vitest';
import { parseTenantId } from '../../../src/core/tenancy/tenant.js';
import { startTestHttpServer, trackHttpServer } from './helpers.js';

describe('POST /v1/internal/tenants', () => {
  const trackServer = trackHttpServer();

  it('requires the control-plane secret and provisions valid tenant ids', async () => {
    const provisioned: string[] = [];
    const started = await startTestHttpServer({
      mode: 'cloud',
      provisionTenant: {
        execute: async (tenantId) => {
          parseTenantId(tenantId);
          provisioned.push(tenantId);
          return { tenantId, token: 'jo_tenant_token' };
        },
      },
    });
    trackServer(started.server);

    const unauthorized = await fetch(`${started.baseUrl}/v1/internal/tenants`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer invalid-secret',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ tenantId: 'tenant01' }),
    });
    expect(unauthorized.status).toBe(401);
    expect(provisioned).toEqual([]);

    const reservedTenant = await fetch(`${started.baseUrl}/v1/internal/tenants`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic-provisioning-secret-long-enough',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ tenantId: 'local' }),
    });
    expect(reservedTenant.status).toBe(400);
    expect(provisioned).toEqual([]);

    const provision = await fetch(`${started.baseUrl}/v1/internal/tenants`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic-provisioning-secret-long-enough',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ tenantId: 'tenant01' }),
    });
    expect(provision.status).toBe(201);
    expect(await provision.json()).toEqual({ tenantId: 'tenant01', token: 'jo_tenant_token' });
    expect(provisioned).toEqual(['tenant01']);
  });
});
