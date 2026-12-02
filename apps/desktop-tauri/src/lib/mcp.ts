import type { ConnectorScopeView } from '@jian/protocol';
import type { CreateMcpServerRequest } from './mcpServer';

/**
 * Where the authorization server sends the person back to. Nothing of the app listens there: the
 * page does not load, and the address in the browser's bar, which has the code, is pasted back.
 * It is loopback because authorization servers take plain http only there; the local gateway
 * accepts it as a `returnTo`.
 */
export const LOGIN_REDIRECT = 'http://127.0.0.1:1/jian/mcp';

/** What the person typed to add a server. */
export interface McpForm {
  name: string;
  transport: 'http' | 'stdio';
  url: string;
  /** One `Name: value` a line. */
  headers: string;
  /** The program and its arguments, as they are typed in a terminal. */
  command: string;
  /** One `NAME=value` a line. */
  env: string;
  /** The server signs people in, instead of taking headers. */
  oauth: boolean;
}

export const emptyForm = (transport: McpForm['transport'] = 'http'): McpForm => ({
  name: '',
  transport,
  url: '',
  headers: '',
  command: '',
  env: '',
  oauth: false,
});

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** Pairs written one to a line, split at the first `separator`; nothing when a line has none. */
function pairs(text: string, separator: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const line of lines(text)) {
    const at = line.indexOf(separator);
    if (at < 1) return null;
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

/** A server that signs people in: it is made once the person has, not before. */
export interface SignIn {
  name: string;
  url: string;
  scope: ConnectorScopeView;
}

/** What is wrong with the form, or what to send: the server to add, or the one to sign in to. */
export function requestOf(
  form: McpForm,
  scope: ConnectorScopeView,
): { request: CreateMcpServerRequest } | { signIn: SignIn } | { problem: string } {
  const name = form.name.trim();
  if (!name) return { problem: 'Give it a name.' };
  if (form.transport === 'http') {
    const url = form.url.trim();
    if (!URL.canParse(url) || !/^https?:/.test(url)) return { problem: 'Give it a web address.' };
    if (form.oauth) return { signIn: { name, url, scope } };
    const headers = pairs(form.headers, ':');
    if (!headers) return { problem: 'Write each header as Name: value.' };
    return {
      request: {
        name,
        transport: 'http',
        scope,
        url,
        headers,
        command: null,
        args: [],
        env: {},
      },
    };
  }
  const [command, ...args] = form.command.trim().split(/\s+/);
  if (!command) return { problem: 'Give it the command that starts it.' };
  const env = pairs(form.env, '=');
  if (!env) return { problem: 'Write each variable as NAME=value.' };
  return {
    request: {
      name,
      transport: 'stdio',
      scope,
      url: null,
      headers: {},
      command,
      args,
      env,
    },
  };
}

/** The code and state in the address the person was sent back to; nothing when it has none. */
export function loginAnswer(typed: string): { code: string; state: string } | null {
  const text = typed.trim();
  const query = URL.canParse(text) ? new URL(text).searchParams : new URLSearchParams(text);
  const code = query.get('code');
  const state = query.get('state');
  return code && state ? { code, state } : null;
}
