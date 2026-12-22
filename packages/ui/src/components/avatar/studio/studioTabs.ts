import type { BotSlot } from '../../../lib/bot/descriptor';

/** Body and iris colors are chosen directly above the preview. */
export type StudioTab = Exclude<BotSlot, 'iris' | 'color'>;

export const studioTabs = [
  { value: 'shape', label: 'Shape' },
  { value: 'eyes', label: 'Eyes' },
  { value: 'hat', label: 'Hat' },
  { value: 'glasses', label: 'Glasses' },
] as const satisfies readonly { value: StudioTab; label: string }[];
