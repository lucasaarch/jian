/** Shared formats for voice input, generated media and the Desktop binary endpoints. */
import type { z } from 'zod';
import type { Defaults, speechProviders } from '#gateway/features/defaults/settings.js';
import type { ImageProvider } from '#gateway/features/models/contracts.js';

export const audioInputTypes = [
  'audio/mpeg',
  'audio/wav',
  'audio/mp4',
  'audio/ogg',
  'audio/webm',
  'audio/flac',
  'audio/aac',
  'audio/opus',
] as const;
export const generatedAudioTypes = ['audio/mpeg', 'audio/wav'] as const;
export const generatedImageTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const maxAudioBytes = 10 * 1024 * 1024;
export const maxMediaBytes = 14 * 1024 * 1024;

export type AudioInput = { data: string; mediaType: (typeof audioInputTypes)[number] };
export type GeneratedMedia = { bytes: Uint8Array; mimeType: string };
export type GeneratedAudio = GeneratedMedia & { mimeType: (typeof generatedAudioTypes)[number] };
export type GeneratedImage = GeneratedMedia & { mimeType: (typeof generatedImageTypes)[number] };
export type SpeechSelection = NonNullable<Defaults['speech']>;
export type SpeechProvider = z.infer<typeof speechProviders>;
export type ImageGenerationSelection = {
  provider: ImageProvider;
  accountId: string;
  modelId: string;
};

export class MediaConfigurationError extends Error {}
