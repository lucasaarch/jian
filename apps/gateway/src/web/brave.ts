import { z } from 'zod';
import { readCappedJson } from '../core/read-capped.js';

export async function braveSearch(
  fetcher: typeof fetch,
  key: string,
  query: string,
  options: { maxResults: number; topic: 'general' | 'news'; days?: number },
  signal?: AbortSignal,
) {
  const news = options.topic === 'news';
  const url = new URL(`https://api.search.brave.com/res/v1/${news ? 'news' : 'web'}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(Math.min(20, options.maxResults)));
  url.searchParams.set('text_decorations', 'false');
  if (options.days) {
    const day = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    url.searchParams.set('freshness', `${day(options.days)},${day(0)}`);
  }
  const response = await fetcher(url.href, {
    headers: { 'X-Subscription-Token': key, accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(20000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      response.status === 401 || response.status === 403
        ? 'The search service refused the key'
        : `The search service answered ${response.status}`,
    );
  }
  const results = z.array(
    z.object({
      title: z.string().optional(),
      url: z.string(),
      description: z.string().optional(),
      age: z.string().optional(),
    }),
  );
  const body = await readCappedJson(response, 5 * 1024 * 1024);
  const items = news
    ? z.object({ results }).parse(body).results
    : (z.object({ web: z.object({ results }).optional() }).parse(body).web?.results ?? []);
  return items.slice(0, options.maxResults).map((item) => ({
    title: item.title ?? item.url,
    url: item.url,
    snippet: (item.description ?? '').slice(0, 1500),
    ...(item.age ? { published: item.age } : {}),
  }));
}
