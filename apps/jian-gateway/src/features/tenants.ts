/**
 * Resolve the tenant before agent routes run. Local installs use their host-issued access
 * token. Managed installations accept only Cloud-issued access tokens for the Gateway
 * audience. The token identifies the tenant already authorized by Cloud.
 */
import { timingSafeEqual } from 'node:crypto';
import { eq, ne } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config, type JianGatewayConfig } from '#gateway/config.js';
import type { JianDatabase, JianTransaction } from '#gateway/database/default.js';
import { initializeTenantAgent } from '#gateway/features/agents/management.js';
import { tenants } from '#gateway/schema.js';

const localTenantId = 'local';
const defaultIssuer = 'https://cloud.usejian.app';

/** Background workers must follow the same tenancy boundary as HTTP authentication. */
export function gatewayTenant(tenantId: string) {
  return config.TENANCY_MODE === 'local' ? tenantId === localTenantId : tenantId !== localTenantId;
}

export function gatewayTenantScope(column: AnyPgColumn) {
  return config.TENANCY_MODE === 'local' ? eq(column, localTenantId) : ne(column, localTenantId);
}

/** Persist an already authenticated tenant before its first tenant-scoped write. */
export async function ensureTenantRow(tx: JianTransaction, tenantId: string) {
  await tx.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
}

export async function prepareLocalTenant(db: JianDatabase) {
  await db.transaction((transaction) => initializeTenantAgent(transaction, localTenantId));
}

export function createTenantResolver(
  config: Pick<JianGatewayConfig, 'TENANCY_MODE' | 'JIAN_CLOUD_URL' | 'JIAN_LOCAL_ACCESS_TOKEN'>,
) {
  return config.TENANCY_MODE === 'local'
    ? localTenant(config.JIAN_LOCAL_ACCESS_TOKEN)
    : cloudTenant(config.JIAN_CLOUD_URL ?? defaultIssuer);
}

function localTenant(token: string | undefined) {
  const expected = token ? Buffer.from(`Bearer ${token}`) : undefined;
  return async (authorization: string | undefined) => {
    if (!expected) return localTenantId;
    const received = Buffer.from(authorization ?? '');
    return expected.length === received.length && timingSafeEqual(expected, received)
      ? localTenantId
      : null;
  };
}

function cloudTenant(origin: string) {
  const issuer = new URL(origin).origin;
  const keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', issuer));

  return async (authorization: string | undefined) => {
    const token = /^Bearer\s+([A-Za-z0-9_.-]+)$/i.exec(authorization ?? '')?.[1];
    if (!token || token.length > 4096) return null;

    try {
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ['ES256'],
        typ: 'at+jwt',
        issuer,
        audience: 'jian-gateway',
        requiredClaims: ['sub', 'exp', 'iat'],
      });
      const tenantId = payload.tenant_id;
      if (
        typeof tenantId === 'string' &&
        /^[a-z0-9]{1,48}$/.test(tenantId) &&
        tenantId !== localTenantId
      ) {
        return tenantId;
      }
    } catch {
      // Malformed tokens and unavailable verification keys both deny the request.
    }

    return null;
  };
}
