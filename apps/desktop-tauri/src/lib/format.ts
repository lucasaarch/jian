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

export const percent = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, Math.round((part * 100) / whole)) : 0;
