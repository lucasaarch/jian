import type { ConnectorScopeView } from '@jian/protocol';
import type { CreateMcpServerRequest, McpServerView, UpdateMcpServerRequest } from './mcpServer';

/** A header or variable as the person edits it. */
export interface Entry {
  /** Stable for React while rows come and go. */
  key: number;
  name: string;
  /** What was typed. Empty on a saved row the person has not touched. */
  value: string;
  /** The gateway already holds a value for this name; it is never sent back. */
  saved: boolean;
}

export type Auth = 'none' | 'oauth' | 'headers';

/** What the person typed to add a server, or changes of one. */
export interface McpForm {
  name: string;
  transport: 'http' | 'stdio';
  url: string;
  auth: Auth;
  headers: Entry[];
  /** The program and its arguments, as they are typed in a terminal. */
  command: string;
  env: Entry[];
  /** For an OAuth server whose authorization server cannot register a client by itself. */
  clientId: string;
}

let counter = 0;
export const blankEntry = (): Entry => ({ key: ++counter, name: '', value: '', saved: false });

export const emptyForm = (transport: McpForm['transport'] = 'http'): McpForm => ({
  name: '',
  transport,
  url: '',
  auth: 'none',
  headers: [],
  command: '',
  env: [],
  clientId: '',
});

const saved = (names: string[]): Entry[] =>
  names.map((name) => ({ key: ++counter, name, value: '', saved: true }));

/** The form of a server that is changed: its secrets are not in it, only that they are set. */
export const formOf = (server: McpServerView): McpForm => ({
  name: server.name,
  transport: server.transport,
  url: server.url ?? '',
  auth: server.auth,
  headers: saved(server.headers),
  command: [server.command, ...server.args].filter(Boolean).join(' '),
  env: saved(server.env),
  clientId: server.oauthClientId ?? '',
});

/** What is wrong with each field; a field that is fine is not in it. */
export type Problems = Partial<
  Record<'name' | 'url' | 'command' | 'clientId' | 'headers' | 'env', string>
>;

/** A row with nothing in it is a row the person has not filled yet, not a mistake. */
const filled = (entries: Entry[]) => entries.filter((e) => e.name.trim() || e.value);

// The gateway's own rule: nothing that could split a header line or end an assignment.
const TOKEN = /^[A-Za-z0-9_-]+$/;

function entryProblem(entries: Entry[], what: string, ignoreCase: boolean): string | undefined {
  const seen = new Set<string>();
  for (const entry of filled(entries)) {
    const name = entry.name.trim();
    if (!name) return `Give each ${what} a name.`;
    if (!TOKEN.test(name)) return `A ${what} name uses letters, digits, - and _ only.`;
    const id = ignoreCase ? name.toLowerCase() : name;
    if (seen.has(id)) return `${name} is there twice.`;
    seen.add(id);
    if (!entry.saved && !entry.value) return `Give ${name} a value.`;
  }
  return undefined;
}

export function problemsOf(form: McpForm): Problems {
  const out: Problems = {};
  if (!form.name.trim()) out.name = 'Give it a name.';
  if (form.transport === 'http') {
    const url = form.url.trim();
    if (!URL.canParse(url) || !/^https?:/.test(url)) out.url = 'Give it a web address.';
    if (form.auth === 'headers') {
      out.headers =
        entryProblem(form.headers, 'header', true) ??
        (filled(form.headers).length === 0 ? 'Add at least one header.' : undefined);
    }
  } else {
    if (!form.command.trim()) out.command = 'Give it the command that starts it.';
    out.env = entryProblem(form.env, 'variable', false);
  }
  return out;
}

export const isValid = (form: McpForm) => Object.values(problemsOf(form)).every((p) => !p);

/** The same, whatever the keys of the rows are, so an untouched form is not "changed". */
export const signature = (form: McpForm) =>
  JSON.stringify({
    ...form,
    headers: form.headers.map(({ key: _, ...rest }) => rest),
    env: form.env.map(({ key: _, ...rest }) => rest),
  });

/** A saved row left alone keeps its value (`null`); otherwise what was typed is sent. */
function table(entries: Entry[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const entry of filled(entries)) {
    out[entry.name.trim()] = entry.saved && !entry.value ? null : entry.value;
  }
  return out;
}

/** The parts of a request that both adding and changing send. */
function shared(form: McpForm) {
  const http = form.transport === 'http';
  const [command, ...args] = form.command.trim().split(/\s+/);
  return {
    name: form.name.trim(),
    url: http ? form.url.trim() : null,
    command: http ? null : (command ?? null),
    args: http ? [] : args,
    oauth: http && form.auth === 'oauth',
    oauthClientId:
      http && form.auth === 'oauth' && form.clientId.trim() ? form.clientId.trim() : null,
    headers: http && form.auth === 'headers' ? table(form.headers) : {},
    env: http ? {} : table(form.env),
  };
}

/** A new server has no saved value to keep, so every value is the typed one. */
export function createRequest(form: McpForm, scope: ConnectorScopeView): CreateMcpServerRequest {
  const request = shared(form);
  const plain = (values: Record<string, string | null>) =>
    Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value ?? '']));
  const { oauth: _oauth, oauthClientId: _clientId, ...plainRequest } = request;
  return {
    ...plainRequest,
    transport: form.transport,
    scope,
    headers: plain(request.headers),
    env: plain(request.env),
  };
}

export const updateRequest = (form: McpForm): UpdateMcpServerRequest => shared(form);
