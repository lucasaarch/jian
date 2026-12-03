const SEARCH = 'https://duckduckgo.com/?q=';

/** What was typed, as an address: a bare name is a site, and what is not an address is looked for. */
export function addressOf(typed: string): string {
  const text = typed.trim();
  if (/^https?:\/\//i.test(text)) return text;
  // `localhost:3000` reads as a scheme, and this computer's have no https.
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?([/?#]|$)/i.test(text))
    return `http://${text}`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  if (!/\s/.test(text) && /^[^/?#]+\.[a-z]{2,}([:/?#]|$)/i.test(text)) return `https://${text}`;
  return `${SEARCH}${encodeURIComponent(text)}`;
}

/** Where a page is, as it is said beside its name. */
export function placeOf(url: string): string {
  if (!URL.canParse(url)) return url;
  const { host, pathname } = new URL(url);
  return host + pathname.replace(/\/$/, '');
}

/** The site of a page, whose cookies can be brought alone. */
export const siteOf = (url: string): string | null =>
  URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? new URL(url).hostname : null;
