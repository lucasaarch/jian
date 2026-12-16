/** The values that tenant defaults and per-agent overrides accept. */
import { z } from 'zod';
import { imageProviders } from '#gateway/features/models/contracts.js';
import { chatModelProviders } from '#gateway/features/providers/accounts.js';
import { defaultField, defaultSearchProvider } from '#gateway/schema.js';

export const speechProviders = z.enum(['google', 'groq', 'openai', 'openrouter', 'xai']);
const liveProviders = z.enum(['openai', 'xai', 'google']);
const liveLanguages = z.enum([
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
]);
const voiceId = z.string().regex(/^[a-z0-9_.-]{1,128}$/i);
const modelId = z.string().trim().min(1).max(200);

export const defaultsSchema = z.strictObject({
  conversationModel: z
    .strictObject({ provider: chatModelProviders, accountId: z.uuid(), modelId })
    .nullable(),
  webSearchProvider: z.enum(defaultSearchProvider.enumValues).nullable(),
  audioAccountId: z.uuid().nullable(),
  liveVoice: z
    .union([
      z.strictObject({
        provider: liveProviders,
        accountId: z.uuid(),
        voiceId: voiceId.optional(),
        language: liveLanguages.optional(),
      }),
      z.strictObject({ disabled: z.literal(true) }),
    ])
    .nullable(),
  speech: z
    .strictObject({
      provider: speechProviders,
      accountId: z.uuid(),
      language: z
        .string()
        .regex(/^(?:auto|[a-z]{2,3}(?:-[A-Z]{2})?)$/)
        .optional(),
      voiceId,
    })
    .nullable(),
  imageGenerationModel: z
    .strictObject({ provider: imageProviders, accountId: z.uuid(), modelId })
    .nullable(),
});

export const patchSchema = defaultsSchema.partial();
export const fieldSchema = z.enum(defaultField.enumValues);
export type Defaults = z.infer<typeof defaultsSchema>;
export type Field = z.infer<typeof fieldSchema>;
