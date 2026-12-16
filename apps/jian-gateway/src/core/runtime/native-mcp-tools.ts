import { createHash } from 'node:crypto';
import type { LlmToolSpec } from '#gateway/core/llm/ports.js';
import type { RuntimeToolCall } from './run-progress.js';
import type { CatalogEntry } from './tool-catalog.js';

interface NativeMcpToolBinding {
  id: string;
  spec: LlmToolSpec;
}

export function nativeMcpToolBindings(entries: readonly CatalogEntry[]) {
  const bindings = new Map<string, NativeMcpToolBinding>();
  for (const { id, description, inputSchema } of entries) {
    if (id.length > 160 || inputSchema.type !== 'object') continue;
    const slug = id
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/[^a-z0-9]+/gi, '_')
      .toLowerCase()
      .slice(0, 35);
    // Punctuation and truncation can map different catalog IDs to the same provider tool name.
    const hash = createHash('sha256').update(id).digest('hex').slice(0, 24);
    const name = `mcp_${slug}_${hash}`;
    if (!bindings.has(name)) bindings.set(name, { id, spec: { name, description, inputSchema } });
  }
  return bindings;
}

export function canonicalMcpToolCall<T extends RuntimeToolCall>(
  bindings: ReadonlyMap<string, NativeMcpToolBinding> | undefined,
  call: T,
): T {
  const binding = bindings?.get(call.toolName);
  if (!binding) return call;
  // The journal and subsequent runs use the same catalog ID and uncertainty checks as fallback.
  return {
    ...call,
    toolName: 'call_mcp_tool',
    input: { id: binding.id, arguments: call.input },
  };
}
