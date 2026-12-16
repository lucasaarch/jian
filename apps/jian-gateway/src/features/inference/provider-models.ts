/** Selects the AI SDK adapter and provider-specific request wrappers for inference. */
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import type { JianGatewayConfig } from '#gateway/config.js';
import { providerApiBases } from '../providers/endpoints.js';
import { providerFetch } from '../providers/transport.js';
import { createCodexModel } from './codex-model.js';
import { type InferenceModelSelection, InferenceRequestError } from './types.js';

export const anthropicIdentity = "You are Claude Code, Anthropic's official CLI for Claude.";
const anthropicSubscriptionHeaders = {
  'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
  'x-app': 'cli',
  'user-agent': 'claude-code/2.1.290 (external, cli)',
};

export function createProviderModel(
  selection: InferenceModelSelection,
  modelId: string,
  credential: string,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
): LanguageModel {
  const fetch = (input: RequestInfo | URL, init?: RequestInit) =>
    providerFetch(
      input,
      init,
      tenancyMode === 'cloud' && selection.provider === 'openai-compatible',
    );

  switch (selection.provider) {
    case 'openai':
      return selection.mode === 'subscription'
        ? createCodexModel(credential, modelId)
        : createOpenAI({ apiKey: credential, fetch })(modelId);
    case 'anthropic':
      return selection.mode === 'subscription'
        ? createAnthropic({
            authToken: credential,
            headers: anthropicSubscriptionHeaders,
            fetch: anthropicSubscriptionFetch(fetch),
          })(modelId)
        : createAnthropic({ apiKey: credential, fetch })(modelId);
    case 'google':
      return createGoogleGenerativeAI({ apiKey: credential, fetch })(modelId);
    case 'openrouter':
      return createOpenAICompatible({
        name: 'openrouter',
        apiKey: credential,
        fetch,
        baseURL: selection.baseUrl ?? providerApiBases.openrouter,
      }).chatModel(modelId);
    case 'groq':
      return createOpenAICompatible({
        name: 'groq',
        apiKey: credential,
        fetch,
        baseURL: providerApiBases.groq,
      }).chatModel(modelId);
    case 'xai':
      return createOpenAICompatible({
        name: 'xai',
        apiKey: credential,
        fetch,
        baseURL: providerApiBases.xai,
      }).chatModel(modelId);
    case 'openai-compatible':
      if (!selection.baseUrl) {
        throw new InferenceRequestError('OpenAI-compatible provider has no base URL.');
      }
      return createOpenAICompatible({
        name: 'compatible',
        apiKey: credential,
        fetch,
        baseURL: selection.baseUrl,
      }).chatModel(modelId);
  }
}

function anthropicSubscriptionFetch(providerFetchAdapter: typeof fetch): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('user-agent', anthropicSubscriptionHeaders['user-agent']);
    let body = init?.body;
    if (typeof body === 'string') {
      try {
        const payload = JSON.parse(body) as { system?: unknown };
        const system =
          typeof payload.system === 'string'
            ? payload.system
            : Array.isArray(payload.system) && payload.system.length === 1
              ? (payload.system[0] as { text?: unknown }).text
              : undefined;
        if (typeof system === 'string' && system.startsWith(anthropicIdentity)) {
          const rest = system.slice(anthropicIdentity.length).trim();
          body = JSON.stringify({
            ...payload,
            system: [
              { type: 'text', text: anthropicIdentity },
              ...(rest ? [{ type: 'text', text: rest }] : []),
            ],
          });
        }
      } catch {
        // Leave malformed request bodies to Anthropic's provider error handling.
      }
    }
    return providerFetchAdapter(input, {
      ...init,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
  };
}
