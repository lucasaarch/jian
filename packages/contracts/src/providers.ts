import { z } from 'zod';
import { credentialSchema } from './security.js';
import {
  geminiVoices,
  speechLanguages,
  voicesForGroq,
  XAI_TRANSCRIPTION_MODEL,
  xaiVoices,
} from './speech.js';

/**
 * One vocabulary for reasoning effort across providers: it maps onto OpenAI's
 * `reasoning.effort`, Anthropic's thinking budget and Gemini's thinking budget. `none` asks
 * for thinking to be off where the provider can disable it.
 *
 * Which of these a model accepts is not in any provider's model listing, so it comes from
 * the gateway's capability table and never from the provider response.
 */
export const reasoningEffortSchema = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

/** Input modalities a model accepts. Also absent from the listings; also from the table. */
export const modelModalitySchema = z.enum(['text', 'image', 'audio', 'video', 'pdf']);

export const modelCapabilitiesSchema = z.strictObject({
  contextWindow: z.number().int().min(4096).max(20_000_000),
  maxOutputTokens: z.number().int().min(256).max(1_000_000),
  reasoningEfforts: z.array(reasoningEffortSchema).max(7),
  /** The vendor serves this model faster for a premium, when the owner asks for it. */
  fast: z.boolean().optional(),
  inputModalities: z.array(modelModalitySchema).min(1).max(5),
  outputModalities: z.array(modelModalitySchema).max(5).optional(),
  /** False when the model takes no tool definitions: a run then sends it none. */
  tools: z.boolean().optional(),
  /** The voices a speech model speaks in, when its listing names them (OpenRouter). */
  voices: z.array(z.string().min(1).max(80)).max(200).optional(),
  /**
   * False when the capability table has no entry for this model: every number above is the
   * gateway's conservative floor, not something the provider stated. The model stays
   * selectable and the panel marks it, because a missing table row is our gap, not a reason
   * to hide a model the account really has.
   */
  known: z.boolean(),
});

export const providerModelSchema = modelCapabilitiesSchema.extend({
  id: z.string().trim().min(1).max(160),
  displayName: z.string().trim().min(1).max(200).optional(),
});

/**
 * What a provider's models endpoint returned, joined with the capability table. `stale` says
 * the provider could not be reached and these are the last models it did return — possibly
 * none. A failed refresh never empties a saved selection and never yields a made-up list.
 */
export const providerModelListSchema = z.strictObject({
  providerId: z.uuid(),
  models: z.array(providerModelSchema).max(1000),
  fetchedAt: z.iso.datetime(),
  stale: z.boolean(),
  reason: z.string().max(300).optional(),
});

/**
 * Anthropic issues two credentials that are not interchangeable. An API key is sent as one;
 * a subscription token, from `claude setup-token`, is only accepted as a bearer from a caller
 * presenting itself as Claude Code. Sending either as the other answers 401, and the owner is
 * the one who knows which they pasted.
 */
export const providerCredentialSchema = z.enum(['key', 'subscription']);

/** The key travels once, on the way in. `createdAt` is the only thing said about it afterwards. */
export const providerInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  kind: z.enum([
    'openai',
    'anthropic',
    'google',
    'openrouter',
    'replicate',
    'groq',
    'xai',
    'ollama',
    'openai-compatible',
  ]),
  // Local servers may need no key; Ollama Cloud may.
  secret: credentialSchema.optional(),
  credential: providerCredentialSchema.optional(),
  // For Ollama, the server root; for an OpenAI-compatible server, its API root through `/v1`.
  baseURL: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .optional(),
  /** What the owner calls this account ("Work"); the gateway names one left unnamed. */
  label: z.string().trim().min(1).max(60).optional(),
});

/**
 * A credential belongs to the installation, which has one owner: signing in to the same vendor
 * once per agent is work nobody would do twice. Which model an agent uses is still its own.
 */
export const providerRecordSchema = providerInputSchema.omit({ secret: true }).extend({
  apiKeyEnv: z.string().optional(),
  authMode: z.enum(['api', 'codex']).optional(),
  credential: providerCredentialSchema.optional(),
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().optional(),
  /**
   * The account runs use. A vendor and authentication mode may hold several live accounts and
   * exactly one of them is active; absent on a credential read from the gateway's environment.
   */
  active: z.boolean().optional(),
});

/** Renaming is the only change an account takes in place: its credential is never shown back. */
export const providerAccountPatchSchema = z.strictObject({
  label: z.string().trim().min(1).max(60),
});

export const codexLoginSchema = z.strictObject({
  status: z.enum(['pending', 'connected', 'failed']),
  verificationUrl: z.url().optional(),
  userCode: z.string().optional(),
  error: z.string().optional(),
});

export const modelSelectionSchema = z.strictObject({
  providerId: z.uuid(),
  modelId: z.string().trim().min(1).max(160),
  reasoningEffort: reasoningEffortSchema.optional(),
  /** Faster output at the vendor's premium price, on a model that offers it. */
  fast: z.boolean().optional(),
  language: z
    .string()
    .refine((code) => speechLanguages.includes(code), 'Unsupported spoken language')
    .optional(),
  voiceName: z.string().trim().min(1).max(40).optional(),
});

export const modelRoleSchema = z.enum([
  'conversation',
  'channel',
  'compaction',
  'image',
  'vision',
  'audio',
  'speech',
  'transcription',
]);

export const executedModelRoles = modelRoleSchema.options;
export const optionalModelRoles: ReadonlySet<ModelRole> = new Set([
  'image',
  'vision',
  'audio',
  'speech',
]);

// Required agent roles use the provider-preferred fallback when omitted. Optional activities default off.
const roleSelection = modelSelectionSchema.nullable().default(null);
// Disabled is distinct from an omitted model (null), which keeps the provider-preferred fallback.
const optionalRoleSelection = z
  .union([modelSelectionSchema, z.literal('disabled')])
  .nullable()
  .default('disabled');

export const modelDefaultsInputSchema = z.strictObject({
  conversation: roleSelection,
  channel: roleSelection,
  compaction: roleSelection.describe(
    'Deprecated and unused: a conversation is compacted by its own model. Accepted so that older clients can still save.',
  ),
  image: optionalRoleSelection,
  vision: optionalRoleSelection.describe(
    'Deprecated and unused: the conversation model reads images itself. Accepted so that older clients can still save.',
  ),
  audio: optionalRoleSelection,
  speech: optionalRoleSelection,
  transcription: roleSelection.describe(
    'Deprecated compatibility alias for audio. Incoming audio uses audio when both have a model selected.',
  ),
});

/** The installation's models: every agent runs on these unless a conversation chose its own. */
export const modelDefaultsRecordSchema = modelDefaultsInputSchema.extend({
  updatedAt: z.iso.datetime(),
});

export type ProviderCredential = z.infer<typeof providerCredentialSchema>;
export type ProviderRecord = z.infer<typeof providerRecordSchema>;
export type ProviderAccountPatch = z.infer<typeof providerAccountPatchSchema>;
export type ProviderModel = z.infer<typeof providerModelSchema>;
export type ProviderModelList = z.infer<typeof providerModelListSchema>;
export type ModelCapabilities = z.infer<typeof modelCapabilitiesSchema>;
export type ModelDefaultsRecord = z.infer<typeof modelDefaultsRecordSchema>;
export type ModelRole = z.infer<typeof modelRoleSchema>;
export type ModelSelection = z.infer<typeof modelSelectionSchema>;
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

/**
 * xAI's text to speech takes no model, so the gateway lists this one for it: a choice in Model
 * defaults like any other, standing for the endpoint itself.
 */
export const XAI_SPEECH_MODEL = 'grok-tts';

/** Providers must implement the endpoint used by the activity, independent of the model. */
export function supportsProviderRole(
  provider: Pick<ProviderRecord, 'kind' | 'authMode'>,
  role: ModelRole,
): boolean {
  if (provider.kind === 'replicate') return role === 'image';
  if (provider.kind === 'groq' && role === 'speech') return true;
  if (['image', 'speech'].includes(role))
    return (
      provider.authMode !== 'codex' &&
      ['openai', 'google', 'xai', 'openrouter'].includes(provider.kind)
    );
  if (['transcription', 'audio'].includes(role))
    return (
      provider.authMode !== 'codex' &&
      ['openai', 'google', 'groq', 'xai', 'openai-compatible', 'openrouter'].includes(provider.kind)
    );
  return true;
}

/** Endpoint compatibility matters as well as input/output modalities. */
export function supportsModelRole(
  provider: Pick<ProviderRecord, 'kind' | 'authMode'>,
  model: Pick<ProviderModel, 'id' | 'inputModalities' | 'outputModalities' | 'known'>,
  role: ModelRole,
): boolean {
  if (!supportsProviderRole(provider, role)) return false;
  if (provider.kind === 'replicate') return model.id === REPLICATE_IMAGE_MODEL;
  const id = model.id.toLowerCase();
  if (provider.kind === 'xai' && (role === 'audio' || role === 'transcription'))
    return id === XAI_TRANSCRIPTION_MODEL;
  if (provider.kind === 'groq' && voicesForGroq(id)) return role === 'speech';
  // OpenRouter says which endpoint serves each model; discovery turns that into modalities:
  // image out is its Image API, audio alone out its speech API, audio alone in its transcriber.
  if (provider.kind === 'openrouter') {
    const out = model.outputModalities ?? [];
    if (role === 'image') return out.includes('image');
    if (role === 'speech') return out.includes('audio') && !out.includes('text');
    if (role === 'audio' || role === 'transcription')
      return model.inputModalities.length === 1 && model.inputModalities[0] === 'audio';
  }
  if (role === 'image')
    return (
      provider.authMode !== 'codex' &&
      ((provider.kind === 'openai' && /^(gpt-image|dall-e)/.test(id)) ||
        (provider.kind === 'google' &&
          id.startsWith('gemini-') &&
          (model.outputModalities?.includes('image') || id.includes('-image'))) ||
        (provider.kind === 'xai' && /^grok-.*image/.test(id)))
    );
  if (role === 'speech')
    return (
      provider.authMode !== 'codex' &&
      ((provider.kind === 'google' && id.includes('tts')) ||
        (provider.kind === 'openai' && /(^tts-|tts)/.test(id)) ||
        (provider.kind === 'xai' && id === XAI_SPEECH_MODEL))
    );
  // The OpenAI transcription endpoint, at OpenAI, at Groq, or on a server the owner runs.
  if (
    (role === 'transcription' || role === 'audio') &&
    ['openai', 'groq', 'openai-compatible'].includes(provider.kind)
  )
    return provider.authMode !== 'codex' && /whisper|transcri/.test(id);
  if (role === 'audio' || role === 'transcription')
    return (
      provider.kind === 'google' &&
      id.startsWith('gemini-') &&
      !/live|native-audio|tts|image|embedding|robotics|computer-use|video|music/.test(id) &&
      (model.inputModalities.includes('audio') ||
        !model.known ||
        /^gemini-(?:[23](?:\.\d+)?-(?:flash|pro)|flash-latest|helium)/.test(id))
    );
  if (role === 'vision')
    return (
      !/image|tts|live|native-audio/.test(id) &&
      (!model.known || model.inputModalities.includes('image'))
    );
  return (
    // A model that takes no text (a transcriber) cannot hold a conversation.
    (!model.inputModalities.length || model.inputModalities.includes('text')) &&
    !/^(gpt-image|dall-e|tts-|whisper)/.test(id) &&
    !/transcribe|embedding|tts|live|native-audio/.test(id) &&
    (!model.outputModalities?.length || model.outputModalities.includes('text'))
  );
}

export const REPLICATE_IMAGE_MODEL = 'black-forest-labs/flux-schnell';
export const liveVoices = {
  openai: ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'],
  google: geminiVoices.map(([name]) => name),
  xai: xaiVoices,
} as const;
export const liveLanguages = [
  'pt-BR',
  'pt-PT',
  'en-US',
  'en-GB',
  'es-MX',
  'es-ES',
  'fr-FR',
  'de-DE',
  'it-IT',
  'ja-JP',
  'ko-KR',
  'hi-IN',
  'cmn-CN',
] as const;
export const liveCallDefaultsSchema = z.union([
  z.strictObject({ mode: z.enum(['ask', 'off']) }),
  z
    .strictObject({
      mode: z.literal('account'),
      accountId: z.uuid(),
      provider: z.enum(['openai', 'google', 'xai']),
      voiceId: z.string().max(128).optional(),
      language: z.enum(liveLanguages).optional(),
    })
    .refine(
      (v) => !v.voiceId || (liveVoices[v.provider] as readonly string[]).includes(v.voiceId),
      'Unknown voice for this provider',
    ),
]);
export type LiveCallDefaults = z.infer<typeof liveCallDefaultsSchema>;

// Missing keys inherit. An explicit null keeps automatic model selection and 'disabled' stays off.
export const agentOverridesSchema = z.strictObject({
  conversation: modelSelectionSchema.nullable().optional(),
  channel: modelSelectionSchema.nullable().optional(),
  image: modelSelectionSchema.nullable().or(z.literal('disabled')).optional(),
  audio: modelSelectionSchema.nullable().or(z.literal('disabled')).optional(),
  speech: modelSelectionSchema.nullable().or(z.literal('disabled')).optional(),
  search: z.enum(['auto', 'brave', 'tavily']).optional(),
  live: liveCallDefaultsSchema.optional(),
});
export const agentDefaultsPatchSchema = z
  .strictObject({
    values: agentOverridesSchema,
    inherit: z.array(agentOverridesSchema.keyof()).max(7),
  })
  .refine(
    ({ values, inherit }) => inherit.every((key) => !Object.hasOwn(values, key)),
    'Choose either an override or inheritance for each setting.',
  );
export type AgentOverrides = z.infer<typeof agentOverridesSchema>;
export type AgentDefaultsPatch = z.infer<typeof agentDefaultsPatchSchema>;

export function effectiveModels(
  base: ModelDefaultsRecord,
  overrides: AgentOverrides,
): ModelDefaultsRecord {
  const { search: _search, live: _live, ...roles } = overrides;
  const result = { ...base, ...roles };
  return { ...result, transcription: result.audio === 'disabled' ? null : result.audio };
}
