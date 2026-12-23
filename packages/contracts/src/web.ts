import { z } from 'zod';
import { credentialSchema } from './security.js';

/**
 * The search service the whole installation shares. One service answers every agent, whatever
 * model it runs on, so a search works the same for all of them; the key is typed once.
 */
export const webSearchProviderSchema = z.enum(['tavily', 'brave']);
export const serviceAccountProviderSchema = webSearchProviderSchema.or(z.literal('typesafe'));
export const serviceAccountSchema = z.strictObject({
  id: z.uuid(),
  provider: serviceAccountProviderSchema,
  name: z.string().min(1).max(60),
  active: z.boolean(),
  updatedAt: z.iso.datetime(),
});
export const serviceAccountInputSchema = z.strictObject({
  provider: serviceAccountProviderSchema,
  name: z.string().trim().min(1).max(60),
  apiKey: credentialSchema,
});
export const serviceAccountRenameSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
});
export type ServiceAccountProvider = z.infer<typeof serviceAccountProviderSchema>;
export type ServiceAccount = z.infer<typeof serviceAccountSchema>;

export const webSearchInputSchema = z.strictObject({
  provider: webSearchProviderSchema,
  apiKey: credentialSchema,
});
export const webSearchEnabledSchema = z.strictObject({ enabled: z.boolean() });

export const webSearchStatusSchema = z.strictObject({
  provider: webSearchProviderSchema,
  enabled: z.boolean().optional(),
  automatic: z.boolean().optional(),
  configured: z.boolean(),
  connected: z.array(webSearchProviderSchema).optional(),
  updatedAt: z.iso.datetime().optional(),
  accounts: z.array(serviceAccountSchema),
});

export type WebSearchStatus = z.infer<typeof webSearchStatusSchema>;
