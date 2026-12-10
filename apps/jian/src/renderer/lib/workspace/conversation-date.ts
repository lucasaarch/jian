const relative = new Intl.RelativeTimeFormat('en', { style: 'narrow' });
export const conversationDate = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function conversationAge(createdAt: string): string | null {
  const timestamp = Date.parse(createdAt);
  if (!Number.isFinite(timestamp)) return null;

  const minutes = Math.floor(Math.max(0, Date.now() - timestamp) / 60_000);
  if (!minutes) return 'Now';
  if (minutes < 60) return relative.format(-minutes, 'minute');
  if (minutes < 1_440) return relative.format(-Math.floor(minutes / 60), 'hour');
  return relative.format(-Math.floor(minutes / 1_440), 'day');
}
