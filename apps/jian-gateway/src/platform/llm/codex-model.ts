import { createOpenAI } from '@ai-sdk/openai';
import { defaultSettingsMiddleware, wrapLanguageModel } from 'ai';
import {
  type ModelSummary,
  type ProviderReasoningEffort,
  reasoningEfforts,
} from '#gateway/core/llm/ports.js';
import { boundedFetch } from '#gateway/platform/http-client/bounded-fetch.js';

const endpoint = 'https://chatgpt.com/backend-api/codex';
// ChatGPT sign-in requires Codex 0.177.1 or later to discover GPT-6.3 Astra.
const CATALOG_CLIENT_VERSION = '0.177.3';
const MAX_EVENT_CHARS = 32 * 1024 * 1024;

function accountHeaders(token: string): Record<string, string> {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as {
      'https://api.openai.com/auth'?: {
        chatgpt_account_id?: string;
        chatgpt_data_residency?: string;
      };
    };
    const account = payload['https://api.openai.com/auth'];
    return {
      ...(account?.chatgpt_account_id ? { 'ChatGPT-Account-ID': account.chatgpt_account_id } : {}),
      ...(account?.chatgpt_data_residency
        ? { 'x-openai-internal-codex-residency': account.chatgpt_data_residency }
        : {}),
    };
  } catch {
    return {};
  }
}

async function foldCompletedResponse(response: Response): Promise<Response> {
  if (!response.ok) return response;
  if (!response.body) throw new Error('The Codex service returned an empty response.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let completed: unknown;
  let failure: string | undefined;
  const output = new Map<number, unknown>();
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? '';
      if (buffer.length > MAX_EVENT_CHARS) throw new Error('The Codex response was too large.');
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('');
        if (!data || data === '[DONE]') continue;
        const payload = JSON.parse(data) as {
          type?: string;
          response?: unknown;
          error?: { message?: string };
          output_index?: number;
          item?: unknown;
        };
        if (
          payload.type === 'response.output_item.done' &&
          typeof payload.output_index === 'number' &&
          payload.item
        ) {
          output.set(payload.output_index, payload.item);
        }
        if (payload.type === 'response.completed') completed = payload.response;
        if (payload.type === 'response.failed' || payload.type === 'response.incomplete') {
          failure = payload.error?.message ?? 'Codex did not complete the response.';
        }
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (!completed) throw new Error(failure ?? 'Codex did not complete the response.');
  if (output.size && completed && typeof completed === 'object') {
    completed = {
      ...completed,
      output: [...output.entries()].sort(([a], [b]) => a - b).map(([, item]) => item),
    };
  }
  return new Response(JSON.stringify(completed), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

export function createCodexModel(token: string, modelId: string) {
  const codexFetch: typeof fetch = async (input, init) => {
    const original = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const inputItems = Array.isArray(original.input) ? [...original.input] : [];
    const instructions = inputItems
      .filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          'role' in item &&
          ['system', 'developer'].includes(String(item.role)),
      )
      .flatMap((item) => {
        if (!item || typeof item !== 'object' || !('content' in item)) return [];
        if (typeof item.content === 'string') return [item.content];
        return Array.isArray(item.content)
          ? item.content
              .filter(
                (part: unknown) =>
                  part && typeof part === 'object' && 'type' in part && part.type === 'input_text',
              )
              .flatMap((part: unknown) =>
                part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
                  ? [part.text]
                  : [],
              )
          : [];
      })
      .join('\n\n');
    const body = {
      model: original.model,
      instructions: instructions || original.instructions || 'You are a helpful assistant.',
      input: inputItems.filter(
        (item) =>
          !(
            item &&
            typeof item === 'object' &&
            'role' in item &&
            ['system', 'developer'].includes(String(item.role))
          ),
      ),
      store: false,
      stream: true,
      ...(original.tools ? { tools: original.tools } : {}),
      ...(original.tool_choice ? { tool_choice: original.tool_choice } : {}),
      ...(original.parallel_tool_calls
        ? { parallel_tool_calls: original.parallel_tool_calls }
        : {}),
      ...(original.reasoning ? { reasoning: original.reasoning } : {}),
      ...(original.service_tier ? { service_tier: original.service_tier } : {}),
    };
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${token}`);
    headers.set('content-type', 'application/json');
    headers.set('accept', 'text/event-stream');
    headers.set('originator', 'jian');
    headers.set('user-agent', 'Jian/0.1.0');
    for (const [name, value] of Object.entries(accountHeaders(token))) headers.set(name, value);
    const response = await boundedFetch(String(input), {
      ...init,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    return original.stream === true ? response : foldCompletedResponse(response);
  };

  return wrapLanguageModel({
    model: createOpenAI({ apiKey: token, baseURL: endpoint, fetch: codexFetch }).responses(modelId),
    middleware: defaultSettingsMiddleware({
      settings: { providerOptions: { openai: { store: false } } },
    }),
  });
}

export async function listCodexModels(token: string): Promise<ModelSummary[]> {
  const headers = accountHeaders(token);
  if (!headers['ChatGPT-Account-ID'])
    throw new Error('ChatGPT login must be renewed before listing models.');
  const response = await boundedFetch(
    `${endpoint}/models?client_version=${CATALOG_CLIENT_VERSION}`,
    {
      headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...headers },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error('The Codex service could not list models.');
  }
  const payload = (await response.json()) as {
    models?: Array<{
      slug?: string;
      display_name?: string;
      visibility?: string;
      multi_agent_reasoning_effort?: string;
      supported_reasoning_levels?: Array<{ effort?: string }>;
    }>;
  };
  return (payload.models ?? [])
    .filter(
      (model): model is typeof model & { slug: string } =>
        typeof model.slug === 'string' &&
        model.slug.length > 0 &&
        !['hide', 'hidden'].includes(model.visibility ?? ''),
    )
    .map((model) => {
      const levels = model.supported_reasoning_levels?.flatMap(({ effort }) =>
        typeof effort === 'string' ? [effort] : [],
      );
      const standard = reasoningEfforts.filter(
        (level): level is ProviderReasoningEffort =>
          level !== 'ultra' && (levels?.includes(level) ?? false),
      );
      const delegatedEffort = standard.find(
        (level) => level === model.multi_agent_reasoning_effort,
      );
      return {
        id: model.slug,
        ...(model.display_name ? { displayName: model.display_name } : {}),
        reasoningEfforts: levels,
        ultraReasoningEffort: levels?.includes('ultra')
          ? (delegatedEffort ?? standard.at(-1))
          : undefined,
      };
    })
    .slice(0, 200);
}
