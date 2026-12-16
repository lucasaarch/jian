/** Adapts OpenAI Responses SDK requests to ChatGPT's subscription inference endpoint. */
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import { codexAccountHeaders, codexOriginator } from '../providers/codex-auth.js';
import { codexApiBase } from '../providers/endpoints.js';
import { providerFetch } from '../providers/transport.js';

export function createCodexModel(token: string, modelId: string): LanguageModel {
  const headers = codexAccountHeaders(token);
  const codexFetch: typeof fetch = async (input, init) => {
    let original: Record<string, unknown>;
    try {
      original = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    } catch {
      throw new Error('The ChatGPT service request was invalid.');
    }
    if (original.stream !== true) throw new Error('ChatGPT inference must use streaming.');

    const inputItems = Array.isArray(original.input) ? original.input : [];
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
          ? item.content.flatMap((part: unknown) =>
              part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
                ? [part.text]
                : [],
            )
          : [];
      })
      .join('\n\n');
    const body = {
      ...original,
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
    };
    const requestHeaders = new Headers(init?.headers);
    requestHeaders.set('authorization', `Bearer ${token}`);
    requestHeaders.set('content-type', 'application/json');
    requestHeaders.set('accept', 'text/event-stream');
    requestHeaders.set('originator', codexOriginator);
    requestHeaders.set('user-agent', 'Jian/0.1.0');
    for (const [name, value] of Object.entries(headers)) requestHeaders.set(name, value);

    return providerFetch(input, {
      ...init,
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(body),
    });
  };

  return createOpenAI({ apiKey: token, baseURL: codexApiBase, fetch: codexFetch }).responses(
    modelId,
  );
}
