/**
 * Where the authorization server sends the person back to. Nothing of the app listens there: the
 * page does not load, and the address in the browser's bar, which has the code, is pasted back.
 * It is loopback because authorization servers take plain http only there; the local gateway
 * accepts it as a `returnTo`.
 */
export const LOGIN_REDIRECT = 'http://127.0.0.1:1/jian/mcp';

/** The code and state in the address the person was sent back to; nothing when it has none. */
export function loginAnswer(typed: string): { code: string; state: string } | null {
  const text = typed.trim();
  const query = URL.canParse(text) ? new URL(text).searchParams : new URLSearchParams(text);
  const code = query.get('code');
  const state = query.get('state');
  return code && state ? { code, state } : null;
}
