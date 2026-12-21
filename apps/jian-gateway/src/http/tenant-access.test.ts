import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { readConfig } from '../config.js';
import { registerTenantAccess } from './tenant-access.js';

test('public route config bypasses cloud tenant auth only for the marked route', async () => {
  const app = Fastify();
  registerTenantAccess(
    app,
    readConfig({
      TENANCY_MODE: 'cloud',
      JIAN_MASTER_KEY: Buffer.alloc(32).toString('base64'),
    }),
  );
  app.get('/v1/public-artifacts/:token', { config: { publicAccess: true } }, async () => ({
    ok: true,
  }));
  app.get('/v1/private', async () => ({ ok: true }));
  try {
    const publicResponse = await app.inject('/v1/public-artifacts/token');
    const privateResponse = await app.inject('/v1/private');
    assert.equal(publicResponse.statusCode, 200);
    assert.equal(privateResponse.statusCode, 401);
  } finally {
    await app.close();
  }
});
