const HERO_LETTER_WIDTH = 0.72;
export const MAX_AGENT_NAME_LENGTH = 80;

/** The size that fits the name in one line of its container, which must be a size container. */
export function agentNameSize(name: string): string {
  const width = [...name.toUpperCase()].reduce(
    (total, character) => total + (character === ' ' ? 0.32 : HERO_LETTER_WIDTH),
    0,
  );
  return `clamp(1rem, calc(100cqi / ${Math.max(1, width).toFixed(2)}), 5rem)`;
}

export function limitAgentNameSpaces(name: string): string {
  let spaces = 0;
  return name.replace(/\s+/gu, () => {
    spaces += 1;
    return spaces === 1 ? ' ' : '';
  });
}

export function capitalizeAgentName(name: string): string {
  const capitalized = name.toLowerCase().replace(/(^| )\p{L}/gu, (start) => start.toUpperCase());
  // Unicode casing can expand a letter and exceed the gateway's limit.
  return capitalized.length <= MAX_AGENT_NAME_LENGTH ? capitalized : name;
}
