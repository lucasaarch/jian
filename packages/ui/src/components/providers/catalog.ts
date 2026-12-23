import { optionalModelRoles } from '@jian/contracts';
import type { ModelCatalog, ProviderModel, ReasoningEffort } from '../../lib/api';

/** The vendors the panel offers, each with what it is and the host variable it falls back to. */
export const providers = [
  {
    kind: 'anthropic',
    name: 'Anthropic',
    description: 'Claude models for your agents.',
    symbol: 'A',
    variables: 'ANTHROPIC_API_KEY or ANTHROPIC_API_TOKEN',
  },
  {
    kind: 'google',
    name: 'Gemini',
    description: "Google's Gemini models.",
    symbol: '✦',
    variables: 'GEMINI_API_KEY',
  },
  {
    kind: 'openai',
    name: 'OpenAI',
    description: 'The OpenAI API, or your ChatGPT account.',
    symbol: '◎',
    variables: 'OPENAI_API_KEY',
  },
  {
    kind: 'openrouter',
    name: 'OpenRouter',
    description: 'Models from multiple providers through OpenRouter.',
    symbol: 'R',
    variables: 'OPENROUTER_API_KEY',
  },
  {
    kind: 'groq',
    name: 'GroqCloud',
    description: 'Fast Whisper transcription for incoming audio, with a free tier.',
    symbol: 'G',
    variables: 'GROQ_API_KEY',
  },
  {
    kind: 'xai',
    name: 'xAI',
    description: 'Grok models from xAI.',
    symbol: 'X',
    variables: 'XAI_API_KEY',
  },
  {
    kind: 'replicate',
    name: 'Replicate',
    description: 'Generate images with FLUX.1 Schnell.',
    symbol: 'R',
    variables: 'REPLICATE_API_TOKEN',
  },
  {
    kind: 'ollama',
    name: 'Ollama',
    description: 'An Ollama server reachable from this gateway.',
    symbol: 'O',
    variables: '',
  },
  {
    kind: 'openai-compatible',
    name: 'Custom server',
    description: 'A server with an OpenAI-compatible API.',
    symbol: 'S',
    variables: '',
  },
] as const;

/**
 * Anthropic issues two credentials and they are not interchangeable, so the owner says which
 * one they pasted rather than the gateway guessing and answering 401 on every run.
 */
export const anthropicCredentials = [
  { value: 'key', label: 'API key', detail: 'Starts with sk-ant-api. Billed per token.' },
  {
    value: 'subscription',
    label: 'Subscription token',
    detail: 'From claude setup-token. Uses your Claude plan.',
  },
] as const;

/**
 * Each activity selects a model independently; the initial choice follows the configured provider preference.
 * `tools` marks the activities that run the model as an agent, where its context window and
 * reasoning levels set the limits; generating images or speech and transcribing audio use
 * neither, so what is not catalogued about their models does not matter.
 */
export const roles = [
  {
    key: 'conversation',
    label: 'Conversations',
    hint: 'Used by chats, the API, WhatsApp, Telegram and webhooks unless a chat selects its own model.',
    runtime: true,
    tools: true,
  },
  {
    key: 'channel',
    label: 'Channels',
    hint: 'WhatsApp, Telegram and webhooks. Uses the conversation model unless a channel model is selected.',
    runtime: true,
    tools: true,
  },
  {
    key: 'image',
    label: 'Image generation',
    hint: 'Generates images with a supported provider, including Replicate.',
    runtime: true,
    tools: false,
  },
  {
    key: 'audio',
    label: 'Incoming audio',
    hint: 'Voice notes and audio files share this model. Gemini also describes relevant sounds; Whisper, from OpenAI, or GroqCloud, transcribes the speech.',
    runtime: true,
    tools: false,
  },
  {
    key: 'speech',
    label: 'Text to speech',
    hint: 'Generates voice replies with OpenAI, Gemini or xAI. Select a model and voice to enable replies.',
    runtime: true,
    tools: false,
  },
] as const;

export type Role = (typeof roles)[number]['key'];
export const optionalRoles = optionalModelRoles;

export const efforts: Array<{ value: ReasoningEffort; label: string }> = [
  { value: 'none', label: 'No reasoning' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra High' },
  { value: 'max', label: 'Maximum' },
];

/** A live provider carries its own key: revoking it takes the key with it. */
export const usableProviders = (catalog: ModelCatalog) =>
  catalog.providers.filter(
    (provider) => !provider.revokedAt && providers.some(({ kind }) => provider.kind === kind),
  );

export const modelLabel = (model: ProviderModel, catalogued = true) =>
  `${model.displayName ?? model.id}${model.known || !catalogued ? '' : ' · capabilities unknown'}`;
