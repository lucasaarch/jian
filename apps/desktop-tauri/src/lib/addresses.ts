/** What was typed as an address, as one: a bare name is a site, and this computer's has no https. */
export function addressOf(typed: string): string {
  const text = typed.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(text);
  return `${local ? 'http' : 'https'}://${text}`;
}
