/**
 * Runs ChatGPT device sign-in for the Gateway. PostgreSQL holds the sealed device
 * challenge, its deadline and its terminal result, so any replica can serve status.
 * A short database claim gives only one replica permission to poll the upstream
 * challenge. Completing a login and storing the provider account share a transaction.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, gt, isNotNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { JianGatewayConfig } from '#gateway/config.js';
import type { createCredentials } from '#gateway/credentials.js';
import type { JianDatabase } from '#gateway/database.js';
import { ProviderResponseError, providerJson } from '#gateway/features/provider-http.js';
import {
  codexTokens,
  createProviders,
  InvalidProviderError,
  providerResponse,
} from '#gateway/features/providers.js';
import { errorResponseSchema, httpError, type RouteHandler } from '#gateway/routes.js';
import { providerDeviceLogins as logins, tenants } from '#gateway/schema.js';

const authOrigin = 'https://auth.openai.com';
const clientId = 'app_EMoamEEZ73f0CkXaXp7hrann';
const loginTtlMs = 15 * 60_000;
const resultTtlMs = 5 * 60_000;
const pollClaimMs = 45_000;
const tenantLoginLimit = 64;

const challengeSchema = z.object({
  user_code: z.string().min(1),
  device_auth_id: z.string().min(1),
  interval: z.coerce.number().int().min(3).max(30).default(5),
});
const approvalSchema = z.object({
  authorization_code: z.string().min(1),
  code_verifier: z.string().min(1),
});
const nextTokens = codexTokens.partial({ refresh_token: true });

type Login = typeof logins.$inferSelect;
type Credentials = ReturnType<typeof createCredentials>;

class LoginCapacityError extends Error {}

function loginScope(tenantId: string, id: string) {
  return and(eq(logins.tenantId, tenantId), eq(logins.id, id));
}

function challengeScope(tenantId: string, id: string) {
  return `provider-device:${tenantId}:${id}`;
}

async function openAuthorizationChallenge(signal?: AbortSignal) {
  const payload = await providerJson(new URL('/api/accounts/deviceauth/usercode', authOrigin), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId }),
    signal,
  });
  return challengeSchema.parse(payload);
}

async function readApproval(challenge: z.infer<typeof challengeSchema>, signal?: AbortSignal) {
  try {
    const payload = await providerJson(new URL('/api/accounts/deviceauth/token', authOrigin), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        device_auth_id: challenge.device_auth_id,
        user_code: challenge.user_code,
      }),
      signal,
    });
    return approvalSchema.parse(payload);
  } catch (error) {
    if (error instanceof ProviderResponseError && (error.status === 403 || error.status === 404)) {
      return null;
    }
    throw error;
  }
}

function exchangeToken(body: URLSearchParams, signal?: AbortSignal) {
  body.set('client_id', clientId);
  return providerJson(new URL('/oauth/token', authOrigin), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal,
  });
}

function tokenExpiresAt(token: string) {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString(),
    );
    return z.object({ exp: z.number() }).parse(payload).exp * 1000;
  } catch {
    return 0;
  }
}

/** The caller holds the provider account lock so rotated refresh tokens are used only once. */
export async function refreshCodexCredential(value: string) {
  const stored = codexTokens.parse(JSON.parse(value));
  if (tokenExpiresAt(stored.access_token) > Date.now() + 120_000) {
    return { accessToken: stored.access_token };
  }

  const refreshed = nextTokens.parse(
    await exchangeToken(
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: stored.refresh_token,
      }),
    ),
  );
  return {
    accessToken: refreshed.access_token,
    next: JSON.stringify({
      access_token: refreshed.access_token,
      refresh_token: refreshed.refresh_token ?? stored.refresh_token,
    }),
  };
}

export function createDeviceLogins(
  db: JianDatabase,
  credentials: Credentials,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
) {
  const accounts = createProviders(db, credentials, tenancyMode);
  const stopping = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let poll: Promise<void> | undefined;
  let nextCleanupAt = 0;

  async function begin(tenantId: string, accountId?: string) {
    if (accountId) {
      const account = await accounts.find(tenantId, accountId);
      if (account?.provider !== 'openai' || account.mode !== 'subscription') {
        throw new InvalidProviderError(
          'Select a connected ChatGPT subscription account to reconnect.',
        );
      }
    }

    const id = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + loginTtlMs);
    await db.transaction(async (tx) => {
      await tx.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
      await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('update');
      const [active] = await tx
        .select({ total: count() })
        .from(logins)
        .where(and(eq(logins.tenantId, tenantId), gt(logins.expiresAt, now)));
      if ((active?.total ?? 0) >= tenantLoginLimit) throw new LoginCapacityError();

      // Reserve capacity before sending the upstream request. The poller skips this
      // row until there is a complete, encrypted device challenge to use.
      await tx.insert(logins).values({
        id,
        tenantId,
        accountId,
        expiresAt,
        intervalMs: 0,
        nextPollAt: expiresAt,
      });
    });

    try {
      const challenge = await openAuthorizationChallenge(stopping.signal);
      const sealed = await credentials.seal(
        challengeScope(tenantId, id),
        JSON.stringify(challenge),
      );
      const intervalMs = challenge.interval * 1000;
      await db
        .update(logins)
        .set({ challenge: sealed, intervalMs, nextPollAt: new Date(Date.now() + intervalMs) })
        .where(loginScope(tenantId, id));

      return {
        loginId: id,
        verificationUrl: `${authOrigin}/codex/device`,
        userCode: challenge.user_code,
      };
    } catch (error) {
      await db.delete(logins).where(loginScope(tenantId, id));
      throw error;
    }
  }

  async function status(tenantId: string, id: string) {
    const [login] = await db
      .select({
        status: logins.status,
        resultAccountId: logins.resultAccountId,
        error: logins.error,
        expiresAt: logins.expiresAt,
      })
      .from(logins)
      .where(loginScope(tenantId, id));
    if (!login) return null;

    if (login.expiresAt <= new Date()) {
      return login.status === 'pending'
        ? { status: 'failed' as const, error: 'The login expired. Start again.' }
        : null;
    }
    if (login.status === 'connected' && login.resultAccountId) {
      const account = await accounts.find(tenantId, login.resultAccountId);
      return account
        ? { status: 'connected' as const, account }
        : { status: 'failed' as const, error: 'The provider account no longer exists.' };
    }
    return { status: login.status, ...(login.error ? { error: login.error } : {}) };
  }

  async function pollLogin(login: Login) {
    const now = new Date();
    const claimedUntil = new Date(now.getTime() + pollClaimMs);
    const scope = loginScope(login.tenantId, login.id);
    const [claimed] = await db
      .update(logins)
      .set({ nextPollAt: claimedUntil })
      .where(
        and(
          scope,
          eq(logins.status, 'pending'),
          lte(logins.nextPollAt, now),
          gt(logins.expiresAt, now),
          isNotNull(logins.challenge),
        ),
      )
      .returning();
    if (!claimed?.challenge) return;

    const claim = and(scope, eq(logins.status, 'pending'), eq(logins.nextPollAt, claimedUntil));
    try {
      const clear = await credentials.open(
        challengeScope(login.tenantId, login.id),
        claimed.challenge,
      );
      const approval = await readApproval(
        challengeSchema.parse(JSON.parse(clear)),
        stopping.signal,
      );
      if (!approval) {
        await db
          .update(logins)
          .set({ nextPollAt: new Date(Date.now() + claimed.intervalMs) })
          .where(claim);
        return;
      }

      const tokens = codexTokens.parse(
        await exchangeToken(
          new URLSearchParams({
            grant_type: 'authorization_code',
            code: approval.authorization_code,
            redirect_uri: `${authOrigin}/deviceauth/callback`,
            code_verifier: approval.code_verifier,
          }),
          stopping.signal,
        ),
      );

      await db.transaction(async (tx) => {
        // Lock the tenant first, as begin() and provider account writes do. The
        // scoped claim prevents a late result from replacing a newer poll's result.
        await tx
          .select({ id: tenants.id })
          .from(tenants)
          .where(eq(tenants.id, login.tenantId))
          .for('update');
        const [current] = await tx
          .select({ id: logins.id })
          .from(logins)
          .where(claim)
          .for('update');
        if (!current) return;

        const account = await createProviders(tx, credentials, tenancyMode).connectCodex(
          login.tenantId,
          tokens,
          login.accountId ?? undefined,
        );
        await tx
          .update(logins)
          .set({
            status: account ? 'connected' : 'failed',
            resultAccountId: account?.id,
            error: account ? null : 'The provider account no longer exists.',
            challenge: null,
            expiresAt: new Date(Date.now() + resultTtlMs),
          })
          .where(claim);
      });
    } catch {
      if (stopping.signal.aborted) {
        await db.update(logins).set({ nextPollAt: new Date() }).where(claim);
        return;
      }
      await db
        .update(logins)
        .set({
          status: 'failed',
          error: 'The login could not be completed. Try again.',
          challenge: null,
          expiresAt: new Date(Date.now() + resultTtlMs),
        })
        .where(claim);
    }
  }

  async function pollDue() {
    const now = new Date();
    const due = await db
      .select()
      .from(logins)
      .where(
        and(
          eq(logins.status, 'pending'),
          lte(logins.nextPollAt, now),
          gt(logins.expiresAt, now),
          isNotNull(logins.challenge),
        ),
      )
      .orderBy(asc(logins.nextPollAt))
      .limit(4);
    const results = await Promise.allSettled(due.map(pollLogin));
    if (results.some((result) => result.status === 'rejected')) {
      throw new Error('A provider device login could not be updated.');
    }

    if (now.getTime() < nextCleanupAt) return;

    await db
      .update(logins)
      .set({
        status: 'failed',
        error: 'The login expired. Start again.',
        challenge: null,
        expiresAt: new Date(now.getTime() + resultTtlMs),
      })
      .where(and(eq(logins.status, 'pending'), lte(logins.expiresAt, now)));
    await db.delete(logins).where(lte(logins.expiresAt, now));
    nextCleanupAt = now.getTime() + 60_000;
  }

  return {
    begin,
    status,
    start(onError: () => void) {
      timer = setInterval(() => {
        if (poll) return;
        poll = pollDue()
          .catch(onError)
          .finally(() => {
            poll = undefined;
          });
      }, 1_000).unref();
    },
    async stop() {
      clearInterval(timer);
      stopping.abort();
      await poll;
    },
  };
}

const startSchema = {
  operationId: 'startCodexLogin',
  summary: 'Start ChatGPT subscription sign-in',
  body: z.object({ accountId: z.uuid().optional() }).default({}),
  response: {
    200: z.object({ loginId: z.uuid(), verificationUrl: z.url(), userCode: z.string() }),
    400: errorResponseSchema,
    401: errorResponseSchema,
    429: errorResponseSchema,
    502: errorResponseSchema,
  },
};

const statusSchema = {
  operationId: 'getCodexLogin',
  summary: 'Read ChatGPT subscription sign-in status',
  params: z.object({ id: z.uuid() }),
  response: {
    200: z.object({
      status: z.enum(['pending', 'connected', 'failed']),
      account: providerResponse.optional(),
      error: z.string().optional(),
    }),
    401: errorResponseSchema,
    404: errorResponseSchema,
  },
};

export function createDeviceLoginEndpoints(logins: ReturnType<typeof createDeviceLogins>) {
  const start: RouteHandler<typeof startSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

    try {
      return await logins.begin(request.tenantId, request.body.accountId);
    } catch (error) {
      if (error instanceof LoginCapacityError) {
        return reply
          .code(429)
          .send({ error: 'Too many device logins are active. Try again shortly.' });
      }
      if (error instanceof InvalidProviderError)
        return reply.code(400).send({ error: error.message });
      request.log.warn('ChatGPT device login could not start');
      return reply.code(502).send({ error: 'ChatGPT device sign-in could not start.' });
    }
  };

  const status: RouteHandler<typeof statusSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    return (
      (await logins.status(request.tenantId, request.params.id)) ??
      reply.code(404).send(httpError.notFound)
    );
  };

  return {
    startCodexLogin: { schema: startSchema, handler: start },
    getCodexLogin: { schema: statusSchema, handler: status },
  };
}
