import type {
  AgentSummary,
  ConnectorAccountView,
  ConnectorScopeView,
  CreateMcpServerRequest,
} from '@jian/protocol';

/**
 * Where the authorization server sends the person back to. Nothing of the app listens there: the
 * page does not load, and the address in the browser's bar, which has the code, is pasted back.
 */
export const LOGIN_REDIRECT = 'http://127.0.0.1:1/jian/mcp';

/** Whether `agent` gets the server: it is for the workspace, or lists the agent. */
export const reaches = ({ scope }: ConnectorAccountView, agentId: string): boolean =>
  scope.type === 'shared' || scope.agents.includes(agentId);

/** What the servers an agent gets are, said once for the page of the agent. */
export interface ForAgent {
  server: ConnectorAccountView;
  /** The agent's own server that takes its place: the one of the workspace is not used. */
  replacedBy: ConnectorAccountView | null;
  /** The workspace's servers this one of the agent's takes the place of. */
  replaces: ConnectorAccountView[];
}

/** The servers an agent gets, the workspace's first. The gateway says which one replaces which. */
export function forAgent(servers: ConnectorAccountView[], agentId: string): ForAgent[] {
  const reached = servers.filter((one) => reaches(one, agentId));
  const own = reached.filter(({ scope }) => scope.type === 'agents');
  return [...reached.filter(({ scope }) => scope.type === 'shared'), ...own].map((server) => ({
    server,
    replacedBy: own.find(({ overrides }) => overrides.includes(server.id)) ?? null,
    replaces: reached.filter(({ id }) => server.overrides.includes(id)),
  }));
}

const list = (names: string[]) =>
  names.length < 3
    ? names.join(' and ')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** Who gets a server, as it reads under its name. */
export function whoGets(scope: ConnectorScopeView, agents: AgentSummary[]): string {
  if (scope.type === 'shared') return 'Every agent';
  const names = scope.agents.map((id) => agents.find((one) => one.id === id)?.name);
  const known = names.filter((name): name is string => Boolean(name));
  // The ones that are not named are agents the person does not see.
  const hidden = names.length - known.length;
  if (known.length === 0) return hidden === 1 ? 'One agent' : `${hidden} agents`;
  return list(hidden > 0 ? [...known, `${hidden} more`] : known);
}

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

/** What is wrong with the form, or what to send. */
export function requestOf(
  form: McpForm,
  scope: ConnectorScopeView,
): { request: CreateMcpServerRequest } | { problem: string } {
  const name = form.name.trim();
  if (!name) return { problem: 'Give it a name.' };
  if (form.transport === 'http') {
    const url = form.url.trim();
    if (!URL.canParse(url) || !/^https?:/.test(url)) return { problem: 'Give it a web address.' };
    const headers = form.oauth ? {} : pairs(form.headers, ':');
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
        oauth: form.oauth,
        oauthClientId: null,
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
      oauth: false,
      oauthClientId: null,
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
