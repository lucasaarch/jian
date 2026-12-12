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
