/** A name as the gateway takes one: lowercase letters, digits, hyphens and underscores. */
export const keyOf = (typed: string) =>
  typed
    .normalize('NFD')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '');
