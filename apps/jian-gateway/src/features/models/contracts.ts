import { z } from 'zod';
import type { chatModelProviders } from '../providers/accounts.js';

export const modelResponse = z.object({
  id: z.string(),
  displayName: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  inputModalities: z.array(z.string()).optional(),
  outputModalities: z.array(z.string()).optional(),
  reasoningEfforts: z.array(z.string()).optional(),
  fast: z.boolean().optional(),
  family: z.string().optional(),
  lifecycle: z.string().optional(),
  tools: z.boolean().optional(),
  price: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }).optional(),
});

export type Model = z.infer<typeof modelResponse>;
export type ChatProvider = z.infer<typeof chatModelProviders>;

export const imageProviders = z.enum(['openai', 'google', 'xai', 'openrouter', 'replicate']);
export type ImageProvider = z.infer<typeof imageProviders>;
export const imageModel = z.object({ id: z.string(), label: z.string() });
export type ImageModel = z.infer<typeof imageModel>;
