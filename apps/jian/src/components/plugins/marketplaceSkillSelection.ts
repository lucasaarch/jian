import type { PluginPreview } from '@jian/protocol';

export type MarketplaceSkill = PluginPreview['bundle']['skills'][number];

const selections = new Map<number, MarketplaceSkill>();

export const marketplaceSkillForEntry = (entry: number | undefined) =>
  entry === undefined ? null : (selections.get(entry) ?? null);

export function setMarketplaceSkillForEntry(
  entry: number | undefined,
  skill: MarketplaceSkill | null,
) {
  if (entry === undefined) return;
  if (skill) selections.set(entry, skill);
  else selections.delete(entry);
}
