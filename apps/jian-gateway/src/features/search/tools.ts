/** Expose the configured provider through the turn's web search tool and Auto protection. */
import { z } from 'zod';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { searchPublicWeb } from './search.js';

export const webSearchTools = [
  defineTool(
    'web_search',
    'Search the public web using the connected provider. Use concise terms, omit private data, and cite result URLs.',
    z.strictObject({ query: z.string().trim().min(1).max(500) }),
    true,
    ({ tenantId, agentId, signal }, { query }) => searchPublicWeb(tenantId, agentId, query, signal),
  ),
];
