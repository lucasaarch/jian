export function webAddress(raw: string): string | undefined {
  const url = URL.parse(raw);
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
    return url.href;
  }
}

/** Interpret the same address forms as the V1 omnibox, including local development servers. */
export function addressFrom(raw: string): string | undefined {
  const typed = raw.trim();
  if (!typed) return;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?([/?#]|$)/i.test(typed)) {
    return webAddress(`http://${typed}`);
  }
  if (!/\s/.test(typed) && /^[^:/?#]+\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(typed)) {
    return webAddress(`https://${typed}`);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(typed)) return webAddress(typed);
  return `https://duckduckgo.com/?q=${encodeURIComponent(typed)}`;
}
