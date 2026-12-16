/** Tenant search credentials and provider requests. A saved preference is never silently substituted. */
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { readAgentDefaults } from '#gateway/features/defaults/selections.js';
import { lockTenantForProviderWrites } from '#gateway/features/providers/accounts.js';
import { providerJson } from '#gateway/features/providers/transport.js';
import { ensureTenantRow } from '#gateway/features/tenants.js';
import { webSearchConnections } from '#gateway/schema.js';

export const webSearchProvider = z.enum(['tavily', 'brave']);
type Provider = z.infer<typeof webSearchProvider>;
const credentialScope = (tenantId: string, provider: Provider) =>
  `web-search:${tenantId}:${provider}`;
const result = z.object({
  url: z.string(),
  title: z.string().nullish(),
  content: z.string().nullish(),
  description: z.string().nullish(),
});
const tavilyReply = z.object({ results: z.array(result) });
const braveReply = z.object({ web: z.object({ results: z.array(result) }).optional() });

export async function webSearchStatus(tenantId: string) {
  const rows = await db
    .select({ provider: webSearchConnections.provider })
    .from(webSearchConnections)
    .where(eq(webSearchConnections.tenantId, tenantId));
  return {
    providers: webSearchProvider.options.filter((provider) =>
      rows.some((row) => row.provider === provider),
    ),
  };
}

export async function connectWebSearch(tenantId: string, provider: Provider, apiKey: string) {
  const credential = await credentials.seal(credentialScope(tenantId, provider), apiKey);
  await db.transaction(async (tx) => {
    await ensureTenantRow(tx, tenantId);
    await lockTenantForProviderWrites(tx, tenantId);
    await tx
      .insert(webSearchConnections)
      .values({ tenantId, provider, credential })
      .onConflictDoUpdate({
        target: [webSearchConnections.tenantId, webSearchConnections.provider],
        set: { credential },
      });
  });
  return webSearchStatus(tenantId);
}

export async function disconnectWebSearch(tenantId: string, provider: Provider) {
  await db.transaction(async (tx) => {
    await lockTenantForProviderWrites(tx, tenantId);
    await tx
      .delete(webSearchConnections)
      .where(
        and(
          eq(webSearchConnections.tenantId, tenantId),
          eq(webSearchConnections.provider, provider),
        ),
      );
  });
  return webSearchStatus(tenantId);
}

async function resolveSearchProvider(tenantId: string, agentId: string) {
  const [defaults, status] = await Promise.all([
    readAgentDefaults(db, tenantId, agentId),
    webSearchStatus(tenantId),
  ]);
  const preferred = defaults?.effective.webSearchProvider;
  return preferred
    ? status.providers.find((provider) => provider === preferred)
    : status.providers[0];
}

export async function hasWebSearch(tenantId: string, agentId: string) {
  return Boolean(await resolveSearchProvider(tenantId, agentId));
}

export async function searchPublicWeb(
  tenantId: string,
  agentId: string,
  query: string,
  signal: AbortSignal,
) {
  const provider = await resolveSearchProvider(tenantId, agentId);
  if (!provider) return { error: 'The selected web search provider is not connected.' };
  const [connection] = await db
    .select()
    .from(webSearchConnections)
    .where(
      and(eq(webSearchConnections.tenantId, tenantId), eq(webSearchConnections.provider, provider)),
    );
  if (!connection) return { error: 'The selected web search provider was disconnected.' };

  const key = await credentials.open(credentialScope(tenantId, provider), connection.credential);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  let results: z.infer<typeof result>[];
  if (provider === 'tavily') {
    const payload = await providerJson(new URL('https://api.tavily.com/search'), {
      method: 'POST',
      signal: deadline,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query,
        search_depth: 'basic',
        max_results: 5,
        include_answer: false,
        include_raw_content: false,
      }),
    });
    results = tavilyReply.parse(payload).results;
  } else {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({
      q: query,
      count: '5',
      country: 'ALL',
      result_filter: 'web',
      text_decorations: 'false',
    }).toString();
    const payload = await providerJson(url, {
      signal: deadline,
      headers: { 'x-subscription-token': key },
    });
    results = braveReply.parse(payload).web?.results ?? [];
  }
  const sources = new Map<string, { url: string; title: string; snippet: string }>();
  for (const row of results) {
    if (sources.size === 5) break;
    const url = row.url.length <= 4096 ? URL.parse(row.url) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      continue;
    if (!sources.has(url.href))
      sources.set(url.href, {
        url: url.href,
        title: row.title?.trim().slice(0, 180) || url.hostname,
        snippet: (row.content ?? row.description ?? '').trim().slice(0, 700),
      });
  }
  return { results: [...sources.values()] };
}
