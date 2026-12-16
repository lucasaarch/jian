import { z } from 'zod';
import type {
  WebSearchConnection,
  WebSearchGateway,
  WebSearchResult,
} from '#gateway/core/web-search/web-search.js';
import { boundedFetch } from '#gateway/platform/http-client/bounded-fetch.js';

const MAX_RESULTS = 5;
const TIMEOUT_MS = 8_000;
const titleAndUrl = z.object({ title: z.string().nullish(), url: z.string() });
const tavilyResponse = z.object({
  results: z.array(titleAndUrl.extend({ content: z.string().nullish() })),
});
const braveResponse = z.object({
  web: z
    .object({ results: z.array(titleAndUrl.extend({ description: z.string().nullish() })) })
    .optional(),
});

export class SearchProviderAdapter implements WebSearchGateway {
  constructor(private readonly fetcher: typeof fetch = boundedFetch) {}

  async search(
    connection: WebSearchConnection,
    query: string,
    signal?: AbortSignal,
  ): Promise<WebSearchResult[]> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const request: RequestInit = {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    };
    if (connection.provider === 'tavily') {
      const response = await this.fetcher('https://api.tavily.com/search', {
        ...request,
        method: 'POST',
        headers: {
          authorization: `Bearer ${connection.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          query,
          search_depth: 'basic',
          max_results: MAX_RESULTS,
          include_answer: false,
          include_raw_content: false,
        }),
      });
      const { results } = tavilyResponse.parse(await readReply(response));
      return normalize(
        results.map(({ url, title, content }) => ({ url, title, snippet: content })),
      );
    }

    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({
      q: query,
      count: String(MAX_RESULTS),
      country: 'ALL',
      result_filter: 'web',
      text_decorations: 'false',
    }).toString();
    const response = await this.fetcher(url, {
      ...request,
      headers: { accept: 'application/json', 'x-subscription-token': connection.apiKey },
    });
    const { web } = braveResponse.parse(await readReply(response));
    return normalize(
      (web?.results ?? []).map(({ url, title, description }) => ({
        url,
        title,
        snippet: description,
      })),
    );
  }
}

async function readReply(response: Response): Promise<unknown> {
  if (response.ok) return response.json();
  await response.body?.cancel();
  throw new Error('Web search provider rejected the request.');
}

function normalize(
  results: {
    url: string;
    title?: string | null;
    snippet?: string | null;
  }[],
): WebSearchResult[] {
  const sources = new Map<string, WebSearchResult>();
  for (const result of results) {
    if (sources.size >= MAX_RESULTS) break;
    const url = result.url.length <= 4096 ? URL.parse(result.url) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      continue;
    if (sources.has(url.href)) continue;
    sources.set(url.href, {
      url: url.href,
      title: result.title?.trim().slice(0, 180) || url.hostname,
      snippet: result.snippet?.trim().replace(/\s+/g, ' ').slice(0, 700) || '',
    });
  }
  return [...sources.values()];
}
