const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const moment = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** A count of tokens as it is read at a glance: 950, 12.3K, 1.2M. */
export const tokens = (count: number) => compact.format(count);

/** What something cost, from millionths of a dollar. Less than a cent is not nothing. */
export const cost = (microUsd: number) =>
  microUsd > 0 && microUsd < 10_000 ? '<$0.01' : money.format(microUsd / 1_000_000);

/** A moment, in the person's own time. */
export const when = (iso: string) => moment.format(new Date(iso));

/** How long something took, as it is read at a glance: 0.4s, 12s, 3m 05s. */
export function took(ms: number): string {
  if (ms < 100) return '<0.1s';
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

export const percent = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, Math.round((part * 100) / whole)) : 0;

/**
 * What the gateway says, as a sentence. It speaks to programs too, and neither begins nor ends as
 * one. What begins with no plain word, as a path or an id does, is left as it begins.
 */
export const sentence = (said: string) => {
  const text = said.trim();
  const begun = /^[a-z][a-z']*(?:[\s,;:]|$)/.test(text)
    ? text[0]?.toUpperCase() + text.slice(1)
    : text;
  return begun === '' || /[.!?…:]["')\]]*$/.test(begun) ? begun : `${begun}.`;
};
