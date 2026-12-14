import { z } from 'zod';
import {
  liveLanguages,
  liveProviders,
  liveVoiceIdPattern,
} from '../../../core/media/live-voice-provider.js';

const language = z.enum(liveLanguages);
export const liveVoicePreferences = {
  voiceId: z.string().regex(liveVoiceIdPattern).optional(),
  language: language.optional(),
};
export const liveVoiceSelection = z.strictObject({
  provider: z.enum(liveProviders),
  accountId: z.uuid(),
  ...liveVoicePreferences,
});

export const liveVoiceDefault = z.union([
  liveVoiceSelection,
  z.strictObject({ disabled: z.literal(true) }),
]);

const typedText = z.string().trim().min(1).max(12_000);
const liveAttachment = {
  data: z.base64().min(4).max(14_000_000),
  filename: z.string().max(255).optional(),
};
export const liveVoiceMessage = z.strictObject({
  id: z.uuid(),
  content: z.union([
    typedText,
    z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('text'), text: typedText }),
          z.strictObject({
            type: z.literal('image'),
            mediaType: z.string().regex(/^image\/(jpeg|png|gif|webp)$/),
            ...liveAttachment,
          }),
          z.strictObject({
            type: z.literal('file'),
            mediaType: z.string().regex(/^(application\/pdf|text\/plain)$/),
            ...liveAttachment,
          }),
        ]),
      )
      .min(1)
      .max(11),
  ]),
});
