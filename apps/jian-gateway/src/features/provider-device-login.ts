/**
 * Runs ChatGPT device sign-in for `/v1/providers/openai/device-login`. The Desktop
 * starts a challenge, directs the user to approve it and polls its stored status.
 * The replica polling OpenAI can be different from the one serving either request.
 * PostgreSQL keeps the encrypted challenge, polling deadline and short-lived result.
 *
 * `nextPollAt` serves as both a schedule and a claim. A replica advances it before
 * talking to OpenAI, then compares that exact value before writing the result. If a
 * replica disappears, another can claim the row once that deadline passes. Account
 * creation or reconnect and the connected status commit in one transaction.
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
  lockTenantForProviderWrites,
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

function dueChallenge(now: Date) {
  return and(
    eq(logins.status, 'pending'),
    lte(logins.nextPollAt, now),
    gt(logins.expiresAt, now),
    isNotNull(logins.challenge),
  );
}

// OpenAI challenge and token exchange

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
    // These responses mean the user has not approved the current challenge yet.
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

async function exchangeApproval(approval: z.infer<typeof approvalSchema>, signal: AbortSignal) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: approval.authorization_code,
    redirect_uri: `${authOrigin}/deviceauth/callback`,
    code_verifier: approval.code_verifier,
  });
  return codexTokens.parse(await exchangeToken(form, signal));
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

/**
 * Models calls this while holding the provider account lock. Read the token's
 * expiration as a refresh hint, with two minutes of margin for the catalog request.
 * When OpenAI returns a rotated token, the caller must save it before releasing the lock.
 */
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

  // Request lifecycle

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
      await lockTenantForProviderWrites(tx, tenantId);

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

  /** Serve persisted status without polling OpenAI from the HTTP request. */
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

  // Background polling and expiry

  async function claimChallenge(tenantId: string, id: string) {
    const now = new Date();
    const claimedUntil = new Date(now.getTime() + pollClaimMs);
    const scope = loginScope(tenantId, id);
    const [claimed] = await db
      .update(logins)
      .set({ nextPollAt: claimedUntil })
      .where(and(scope, dueChallenge(now)))
      .returning();
    if (!claimed?.challenge) return null;

    const ownsClaim = and(scope, eq(logins.status, 'pending'), eq(logins.nextPollAt, claimedUntil));
    return { login: claimed, challenge: claimed.challenge, ownsClaim };
  }

  type ClaimedChallenge = NonNullable<Awaited<ReturnType<typeof claimChallenge>>>;

  async function completeLogin(
    { login, ownsClaim }: ClaimedChallenge,
    tokens: z.infer<typeof codexTokens>,
  ) {
    await db.transaction(async (tx) => {
      // Preserve the provider lock order and recheck the claim after the network calls.
      await lockTenantForProviderWrites(tx, login.tenantId);
      const [current] = await tx
        .select({ id: logins.id })
        .from(logins)
        .where(ownsClaim)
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
        .where(ownsClaim);
    });
  }

  async function pollLogin(candidate: Login) {
    const claimed = await claimChallenge(candidate.tenantId, candidate.id);
    if (!claimed) return;

    const { login, challenge, ownsClaim } = claimed;
    try {
      const clear = await credentials.open(challengeScope(login.tenantId, login.id), challenge);
      const approval = await readApproval(
        challengeSchema.parse(JSON.parse(clear)),
        stopping.signal,
      );
      if (!approval) {
        await db
          .update(logins)
          .set({ nextPollAt: new Date(Date.now() + login.intervalMs) })
          .where(ownsClaim);
        return;
      }

      const tokens = await exchangeApproval(approval, stopping.signal);
      await completeLogin(claimed, tokens);
    } catch {
      if (stopping.signal.aborted) {
        // Give a healthy replica an immediate chance to resume a canceled poll.
        await db.update(logins).set({ nextPollAt: new Date() }).where(ownsClaim);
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
        .where(ownsClaim);
    }
  }

  async function pollDue() {
    const now = new Date();
    const due = await db
      .select()
      .from(logins)
      .where(dueChallenge(now))
      .orderBy(asc(logins.nextPollAt))
      .limit(4);
    const results = await Promise.allSettled(due.map(pollLogin));
    if (results.some((result) => result.status === 'rejected')) {
      throw new Error('A provider device login could not be updated.');
    }

    if (now.getTime() < nextCleanupAt) return;

    // Keep a terminal status long enough for a Desktop poll to see why the login ended.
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

// HTTP endpoints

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
