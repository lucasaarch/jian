/** Native and utility-process failures can cross realms, so `instanceof Error` is not enough. */
export function browserErrorMessage(
  value: unknown,
  fallback: string,
  seen = new WeakSet<object>(),
): string {
  if (typeof value === 'string' && value.trim()) return value;
  if (!value || typeof value !== 'object') return fallback;
  if (seen.has(value)) return fallback;
  seen.add(value);

  const error = value as { message?: unknown; reason?: unknown; cause?: unknown };
  for (const detail of [error.message, error.reason, error.cause]) {
    if (typeof detail === 'string' && detail.trim()) return detail;
    if (detail && typeof detail === 'object' && detail !== value) {
      const nested = browserErrorMessage(detail, '', seen);
      if (nested) return nested;
    }
  }
  return fallback;
}
