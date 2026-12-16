import type { ChatProviderKind } from '#gateway/core/providers/provider.js';

/** Fixed API bases shared by model discovery and chat inference adapters. */
export const providerApiBases: Record<Exclude<ChatProviderKind, 'openai-compatible'>, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  xai: 'https://api.x.ai/v1',
};

export const codexApiBase = 'https://chatgpt.com/backend-api/codex';
