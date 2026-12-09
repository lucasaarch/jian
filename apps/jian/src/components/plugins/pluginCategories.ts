/** Categories shown for every built-in plugin, keyed by its stable plugin id. */
export const officialPluginCategories: Record<string, string> = {
  atlassian: 'Project Management',
  canva: 'Design & Media',
  clickup: 'Project Management',
  composio: 'Automation',
  elevenlabs: 'Design & Media',
  figma: 'Design & Media',
  github: 'Developer Tools',
  heygen: 'Design & Media',
  higgsfield: 'Design & Media',
  'hostinger-mail': 'Email & Calendar',
  'icloud-calendar': 'Email & Calendar',
  'icloud-mail': 'Email & Calendar',
  linear: 'Project Management',
  mcp: 'Developer Tools',
  notion: 'Project Management',
  outlook_calendar: 'Email & Calendar',
  outlook_email: 'Email & Calendar',
  railway: 'Developer Tools',
  shopify: 'Commerce',
  slack: 'Communication',
  superpowers: 'Developer Tools',
  teams: 'Communication',
  vercel: 'Developer Tools',
  x: 'Social & Marketing',
};

export type CategoryGroup<T> = { category: string; items: T[] };

/** Groups entries case-insensitively and keeps each group in a stable, readable name order. */
export function groupByCategory<T>(
  items: readonly T[],
  categoryOf: (item: T) => string | null | undefined,
  nameOf: (item: T) => string,
): CategoryGroup<T>[] {
  const groups = new Map<string, CategoryGroup<T>>();

  for (const item of items) {
    const supplied = categoryOf(item)?.trim().replace(/\s+/g, ' ');
    const category = supplied
      ? supplied[0].toLocaleUpperCase('en-US') + supplied.slice(1)
      : 'Other';
    const key = category.toLocaleLowerCase('en-US');
    const group = groups.get(key) ?? { category, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((group) => ({
      ...group,
      items: [...group.items].sort((left, right) =>
        nameOf(left).localeCompare(nameOf(right), 'en', { sensitivity: 'base' }),
      ),
    }))
    .sort((left, right) =>
      left.category.localeCompare(right.category, 'en', { sensitivity: 'base' }),
    );
}
