import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GatewayApi } from '../../lib/api';
import { index } from '../library/directory';
import { Catalog } from './plugins-screen';

vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  gatewayApi: () => ({
    ...read,
    customConnectors: async () => [],
    health: async () => ({ mode: 'server' }),
  }),
}));

vi.mock('../../lib/query/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/query/agent')>()),
  useAgent: () => ({ id: 'a1' }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const address = vi.hoisted(() => ({ query: '', replace: vi.fn(), push: vi.fn() }));
vi.mock('../../platform/navigation', () => ({
  usePathname: () => '/agents/a1/plugins',
  useRouter: () => ({ replace: address.replace, push: address.push }),
  useSearchParams: () => new URLSearchParams(address.query),
}));
// No skill on this gateway: what the Skills tab does with them is its own test's.
const api = vi.hoisted(() => ({
  replaceMcpServers: vi.fn(async (servers: unknown[]) => servers),
  checkMcpServer: vi.fn(),
  skills: async () => [],
  builtinSkills: async () => [],
}));
vi.mock('../../lib/workspace', () => ({
  useActions: () => ({
    api: api as unknown as GatewayApi,
    mutate: async (run: () => Promise<unknown>) => {
      await run();
      return true;
    },
    busy: false,
  }),
  useProfileId: () => 'a1',
  notifyError: vi.fn(),
}));
const read = vi.hoisted(() => ({
  githubIntegration: vi.fn(),
  xIntegration: vi.fn(),
  mcpServers: vi.fn(),
  profiles: async () => [],
}));
vi.mock('../../lib/query/client', () => ({ panelApi: () => read }));

const githubCallback = 'https://jian.example.test/v1/integrations/github/callback';
const xCallback = 'https://jian.example.test/v1/integrations/x/callback';
const app = {
  appId: 7,
  name: 'Jian for Harbor',
  slug: 'jian-for-harbor',
  url: 'https://github.com/apps/jian-for-harbor',
};
const account = {
  id: '6f0c1c1e-2d55-4a53-9d6e-0a1b2c3d4e5f',
  installationId: 11,
  accountId: 12,
  login: 'harbor-labs',
  type: 'Organization',
  connectedAt: '2026-11-01T00:00:00.000Z',
};
const none = { configured: false, accounts: [] };

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  address.query = '';
  address.replace.mockClear();
  address.push.mockClear();
  read.githubIntegration.mockReset().mockResolvedValue(none);
  read.xIntegration.mockReset().mockResolvedValue(none);
  read.mcpServers.mockReset().mockResolvedValue([]);
  api.replaceMcpServers.mockClear();
  api.checkMcpServer.mockReset().mockImplementation(async (name: string) => ({
    name,
    reachable: true,
    tools: [],
    checkedAt: '2026-11-05T00:00:00.000Z',
  }));
  vi.spyOn(window, 'open').mockReturnValue(null);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = '';
});

async function show() {
  index.clear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={client}>
        <Suspense fallback={<p role="status">Loading</p>}>
          <Catalog id="" />
        </Suspense>
      </QueryClientProvider>,
    ),
  );
  // Inside act, as what the gateway answers arrives after the first render.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

/** A row's name: the first of the words a row cuts short. */
const nameOf = (row: Element) => row.querySelector('.truncate')?.textContent ?? '';
const rows = (section?: string) => [
  ...host.querySelectorAll(section ? `ul[aria-label="${section}"] li` : 'ul li'),
];
const names = (section?: string) => rows(section).map(nameOf);
const row = (name: string) => rows().find((item) => nameOf(item) === name);
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
    (item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name,
  );
const press = async (name: string, within?: ParentNode) => {
  const found = button(name, within);
  if (!found) throw new Error(`no ${name}`);
  await act(async () => found.click());
};
/** Clicks a connector's row, which opens its page. */
const open = async (name: string) => {
  const found = row(name)?.querySelector('button');
  if (!found) throw new Error(`no row ${name}`);
  await act(async () => found.click());
};
const dialogs = () => [...document.querySelectorAll('[role="dialog"]')];
const type = async (input: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const search = async (text: string) => {
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search plugins"]');
  if (!field) throw new Error('no search');
  await type(field, text);
};

const tickets = { name: 'harbor_tickets', transport: 'http', url: 'https://tickets.example.test' };

it('lists supported connectors and saved custom servers', async () => {
  read.githubIntegration.mockResolvedValue({ ...none, callbackUrl: githubCallback });
  read.xIntegration.mockResolvedValue({ ...none, callbackUrl: xCallback });
  read.mcpServers.mockResolvedValue([tickets]);

  await show();

  expect(names('Available').sort()).toEqual([
    'ClickUp',
    'ElevenLabs',
    'GitHub',
    'HeyGen',
    'Higgsfield',
    'Linear',
    'Notion',
    'X',
  ]);
  expect(row('GitHub')?.querySelector('[aria-label="Verified"]')).not.toBeNull();
  expect(names('Connected')).toEqual(['harbor_tickets']);
});

it("counts a server saved at an app's address as that app, never as a custom connector", async () => {
  read.mcpServers.mockResolvedValue([
    { name: 'docs', transport: 'http', url: 'https://mcp.notion.com/mcp/', auth: 'oauth' },
    // Connected before Atlassian moved to v2: still its connector.
    {
      name: 'atlassian',
      transport: 'http',
      url: 'https://mcp.atlassian.com/v1/mcp',
      auth: 'oauth',
    },
    {
      name: 'aws_prod',
      transport: 'stdio',
      command: 'uvx',
      args: ['mcp-proxy-for-aws-cli@latest', 'https://aws-mcp.us-east-1.api.aws/mcp'],
    },
  ]);

  await show();

  expect(names('Connected')).toEqual(['Notion', 'atlassian', 'aws_prod']);
  expect(names()).not.toContain('docs');
  expect(names()).toContain('atlassian');
  expect(names()).toContain('aws_prod');
  expect(host.textContent).not.toContain('Connector · Custom');

  // A row opens the connector's own page, which goes back to the tab it was opened from.
  await open('Notion');
  expect(address.push).toHaveBeenCalledWith('/plugins/notion');
  expect(dialogs()).toEqual([]);
});

it('lists connected apps first on All', async () => {
  read.mcpServers.mockResolvedValue([
    { name: 'notion', transport: 'http', url: 'https://mcp.notion.com/mcp', auth: 'oauth' },
  ]);
  await show();
  expect(names()).toHaveLength(6);
  expect(names()[0]).toBe('Notion');
  expect(row('Notion')?.textContent).toContain('1 connection');
});

it('lists only the connectors this gateway can finish connecting', async () => {
  // A gateway that says nothing of X, and has no address GitHub could send the owner back to.
  read.xIntegration.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));

  await show();

  expect(names()).toContain('Linear');
  expect(names()).not.toContain('GitHub');
  expect(names()).not.toContain('X');
  await act(async () => root?.unmount());

  read.xIntegration.mockReset().mockResolvedValue({ ...none, callbackUrl: xCallback });
  await show();

  expect(names()).toContain('X');
  expect(names()).not.toContain('GitHub');
});

it('searches connector descriptions and categories', async () => {
  read.githubIntegration.mockResolvedValue({ ...none, callbackUrl: githubCallback });
  read.xIntegration.mockResolvedValue({ ...none, callbackUrl: xCallback });
  read.mcpServers.mockResolvedValue([tickets]);

  await show();

  // By what a connector gives, not only its name; a search is not cut to the first few.
  await search('pull requests');
  expect(names()).toEqual(['GitHub']);
  await search('nothing like this');
  expect(names()).toEqual([]);
  expect(host.textContent).toContain('No matching plugins.');
  await search('');

  await search('social');
  expect(names()).toEqual(['X']);
  await search('nothing like this');
  expect(host.textContent).toContain('No matching plugins.');
});

it('reports a gateway failure and lets the owner retry', async () => {
  read.mcpServers.mockRejectedValue(new Error('Unreachable'));
  await show();
  expect(host.textContent).toContain('Could not load');
  read.mcpServers.mockResolvedValue([]);
  await press('Retry');
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
  expect(names()).toContain('Notion');
});
it('keeps skills outside the catalog', async () => {
  await show();
  expect(button('Skills')).toBeUndefined();
  expect(button('Add connector')).toBeDefined();
});

it('says on its row that GitHub is connected, and leads the list with it', async () => {
  read.githubIntegration.mockResolvedValue({ ...none, callbackUrl: githubCallback });

  await show();
  await search('github');
  expect(row('GitHub')?.textContent).not.toContain('1 connection');
  await act(async () => root?.unmount());
  document.body.innerHTML = '';

  read.githubIntegration.mockResolvedValue({
    configured: true,
    permissionsVerified: true,
    app,
    callbackUrl: githubCallback,
    accounts: [account],
  });

  await show();
  expect(names()[0]).toBe('GitHub');
  expect(row('GitHub')?.textContent).toContain('1 connection');
  await open('GitHub');
  expect(address.push).toHaveBeenCalledWith('/plugins/github');
});

it('sends an owner GitHub or X left on Plugins on to that connector, outcome and all', async () => {
  const { toast } = await import('sonner');
  vi.mocked(toast.success).mockClear();
  address.query = 'github=connected';

  await show();

  // Replaced, so Back does not return to an address that would send them here again.
  expect(address.replace).toHaveBeenCalledWith('/plugins/github/web?github=connected');
  // The connector's page says the outcome, once.
  expect(toast.success).not.toHaveBeenCalled();
  await act(async () => root?.unmount());
  address.replace.mockClear();

  address.query = 'x=failed';
  await show();
  expect(address.replace).toHaveBeenCalledWith('/plugins/x/web?x=failed');
});
