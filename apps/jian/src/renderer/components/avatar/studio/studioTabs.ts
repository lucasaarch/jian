import type { BotSlot } from '../../../lib/bot/descriptor';

/** Iris options are chosen alongside the bot, under the Eyes tab. */
export type StudioTab = Exclude<BotSlot, 'iris'>;

export const studioTabs = [
  { value: 'shape', label: 'Shape' },
  { value: 'color', label: 'Color' },
  { value: 'eyes', label: 'Eyes' },
  { value: 'hat', label: 'Hat' },
  { value: 'glasses', label: 'Glasses' },
] as const satisfies readonly { value: StudioTab; label: string }[];
