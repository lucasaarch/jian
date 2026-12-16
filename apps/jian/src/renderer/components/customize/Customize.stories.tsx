import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test';
import type { OfficialPlugin } from '../../api/local-mcp';
import { useWorkspaceShell } from '../../hooks/workspace/useWorkspaceShell';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Shell } from '../shell/Shell';
import { WorkspaceContent } from '../workspace/WorkspaceContent';
import { WorkspacePages } from '../workspace/WorkspacePages';
import { PluginsPage } from './PluginsPage';
import { PluginsWorkspace } from './PluginsWorkspace';
import { SkillsPage } from './SkillsPage';

const markdown =
  '---\nname: garden\ndescription: Check the soil\n---\n\n## Before watering\n\n- Check the soil.\n- Water after checking the soil.';

const officialPlugins = (
  [
    { id: 'github', name: 'GitHub', category: 'Developer Tools' },
    { id: 'atlassian', name: 'Atlassian', category: 'Productivity' },
    { id: 'linear', name: 'Linear', category: 'Productivity' },
  ] as const
).map(
  (plugin): OfficialPlugin => ({
    ...plugin,
    description: 'Connect a test account.',
    tokenLabel: 'API token',
    documentation: 'https://example.com/docs',
  }),
);

const cloudFlowId = '310e973d-1fb9-4015-b5d2-17679e674ad6';
const openCloudLink = fn(async (_url: string) => {});
const mcpOAuthFlowId = '39305d75-23ed-42b0-83cb-f3a2e13f7237';
const mcpOAuthState = 'a'.repeat(64);
const mcpOAuthRedirect = 'http://127.0.0.1:43210/oauth/f84ca244f22f91184724b637e1d34d2f';
const mcpAuthorizationUrl = `https://tools.example.com/authorize?state=${mcpOAuthState}`;

const meta = {
  title: 'Workspace/Customize',
  parameters: { layout: 'fullscreen' },
  beforeEach({ id }) {
    const originalFetch = window.fetch;
    const originalBridge = window.jian;
    const cloud = id.endsWith('--connect-jian-cloud-accounts');
    const customOAuth = id.endsWith('--connect-remote-mcp-with-o-auth');
    if (cloud) {
      openCloudLink.mockClear();
      window.jian = { ...originalBridge, openLink: openCloudLink };
    }
    if (customOAuth) {
      window.jian = {
        ...originalBridge,
        mcpOAuth: {
          prepare: async () => ({ id: 'fixture-callback', redirectUri: mcpOAuthRedirect }),
          authorize: async (id, url) => {
            expect({ id, url }).toEqual({ id: 'fixture-callback', url: mcpAuthorizationUrl });
            return { code: 'fixture-code', state: mcpOAuthState };
          },
          cancel: async () => {},
        },
      };
    }
    const linked = { github: false, notion: false };
    let signedIn = false;
    let accountStarted = false;
    const gatewayState = useGatewaysStore.getState().gateways;
    const workspaceState = useWorkspaceStore.getState();
    const detail = id.endsWith('--official-plugin-details-and-draft');
    if (detail) {
      useWorkspaceStore.setState({ lastAgent: null, selection: null, preferences: {} });
      useGatewaysStore
        .getState()
        .setConnections([{ id: 'local', kind: 'local', name: 'This device' }]);
      useGatewaysStore.getState().setStatus('local', 'connected');
    }
    let skills: { name: string; description: string; version: number; available: boolean }[] = [];
    let servers: { name: string; transport: 'http' | 'stdio'; officialPlugin?: string }[] = detail
      ? [{ name: 'github-work', transport: 'http', officialPlugin: 'github' }]
      : [];
    let personal = false;
    let linkAttempts = 0;
    let pairingReads = 0;
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === '/gateways/local/v1/workspace/skills') {
        const body = await request.json();
        switch (body.action) {
          case 'list':
            return Response.json({ skills, builtins: [], nextOffset: null });
          case 'create':
            skills = [
              { name: 'garden', description: 'Check the soil', version: 1, available: true },
            ];
            return Response.json(skills[0]);
          case 'read':
            return Response.json({ ...skills[0], markdown });
          case 'history':
            return Response.json({ currentVersion: 1, revisions: [] });
        }
      }
      if (path === '/gateways/local/v1/agents/mira/plugins/personal-whatsapp') {
        if (request.method === 'POST') {
          personal = true;
          linkAttempts++;
          pairingReads = 0;
        }
        if (personal && request.method === 'GET') pairingReads++;
        const retrying = personal && linkAttempts === 1 && pairingReads === 1;
        const linked = personal && linkAttempts > 1 && pairingReads > 1;
        if (request.method === 'DELETE') personal = false;
        return Response.json({
          status: retrying ? 'error' : linked ? 'connected' : personal ? 'qr' : 'disconnected',
          retrying,
          accountId: linked ? '15005550100@s.whatsapp.net' : null,
          qr:
            personal && !linked && !retrying
              ? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a1sAAAAASUVORK5CYII='
              : null,
          error: retrying ? 'WhatsApp did not respond in time. Retrying automatically.' : null,
        });
      }
      if (path === '/cloud/v1/cloud/account') {
        if (request.method === 'POST' && cloud) {
          accountStarted = true;
          return new Response(null, { status: 202 });
        }
        if (request.method === 'DELETE' && cloud) {
          signedIn = false;
          accountStarted = false;
          return new Response(null, { status: 204 });
        }
        if (accountStarted && !signedIn) {
          signedIn = true;
          return Response.json({ status: 'authorizing' });
        }
        return Response.json(
          signedIn ? { status: 'connected', login: 'cloud-owner' } : { status: 'disconnected' },
        );
      }
      const cloudPrefix = '/cloud/v1/cloud/plugins';
      if (signedIn && path.startsWith(`${cloudPrefix}/`)) {
        const plugin = path.includes('/github/') ? 'github' : 'notion';
        const connection =
          plugin === 'github'
            ? { id: cloudFlowId, installationId: '12', login: 'greenhouse' }
            : { id: cloudFlowId, workspaceId: 'workspace-a', workspaceName: 'Garden team' };
        if (path.endsWith('/flows')) {
          expect(request.method).toBe('POST');
          return Response.json(
            {
              id: cloudFlowId,
              expiresAt: '2030-01-01T12:00:00Z',
              authorizeUrl:
                plugin === 'github'
                  ? 'https://github.com/login/oauth/authorize?state=github-test'
                  : 'https://api.notion.com/v1/oauth/authorize?state=notion-test',
            },
            { status: 201 },
          );
        }
        if (path.endsWith(`/flows/${cloudFlowId}`)) {
          return Response.json(
            plugin === 'github'
              ? { status: 'ready', installations: [{ id: '12', login: 'greenhouse' }] }
              : {
                  status: 'ready',
                  workspace: { workspaceId: 'workspace-a', workspaceName: 'Garden team' },
                },
          );
        }
        if (path.endsWith('/complete')) {
          expect(await request.json()).toEqual(plugin === 'github' ? { installationId: '12' } : {});
          linked[plugin] = true;
          return Response.json(connection);
        }
        if (path.endsWith('/connections')) return Response.json(linked[plugin] ? [connection] : []);
        if (path.endsWith(`/connections/${cloudFlowId}`) && request.method === 'DELETE') {
          linked[plugin] = false;
          return new Response(null, { status: 204 });
        }
      }
      if (path === '/gateways/local/v1/local/plugins') return Response.json(officialPlugins);
      if (/^\/gateways\/(?:local|cloud-fixture)\/v1\/mcp\/capabilities$/.test(path)) {
        const local = path.startsWith('/gateways/local/');
        return Response.json({ stdio: local, httpAuthenticationRequired: !local });
      }
      if (/^\/gateways\/(?:local|cloud-fixture)\/v1\/mcp\/servers$/.test(path)) {
        if (request.method === 'GET') return Response.json(servers);
        const body = await request.json();
        if (id.endsWith('--connect-stdio-mcp')) {
          expect(body).toEqual({
            name: 'garden-tools',
            command: 'node',
            args: ['server.mjs'],
          });
        } else if (id.endsWith('--connect-remote-mcp-with-headers')) {
          expect(body).toEqual({
            name: 'garden-tools',
            url: 'https://tools.example.com/mcp',
            headers: { Authorization: 'Bearer fixture-token' },
          });
        } else {
          expect(body).toEqual({ name: 'garden-tools', url: 'https://tools.example.com/mcp' });
        }
        servers = [{ name: body.name, transport: body.command ? 'stdio' : 'http' }];
        return Response.json({ name: body.name }, { status: 201 });
      }
      if (customOAuth && path === '/gateways/cloud-fixture/v1/mcp/oauth') {
        expect(await request.json()).toEqual({
          name: 'garden-tools',
          url: 'https://tools.example.com/mcp',
          redirectUri: mcpOAuthRedirect,
        });
        return Response.json({ id: mcpOAuthFlowId, authorizationUrl: mcpAuthorizationUrl });
      }
      if (
        customOAuth &&
        path === `/gateways/cloud-fixture/v1/mcp/oauth/${mcpOAuthFlowId}/complete`
      ) {
        expect(await request.json()).toEqual({ code: 'fixture-code', state: mcpOAuthState });
        servers = [{ name: 'garden-tools', transport: 'http' }];
        return Response.json({ name: 'garden-tools' }, { status: 201 });
      }
      if (path === '/gateways/local/v1/local/mcp/servers') {
        if (request.method === 'GET') return Response.json(servers);
        const body = await request.json();
        servers = [{ name: body.name, transport: 'http' }];
        return Response.json({ name: body.name }, { status: 201 });
      }
      if (detail && path.startsWith('/gateways/local/v1/')) {
        if (path === '/gateways/local/v1/projects/github/repositories') {
          return Response.json({
            connected: true,
            incomplete: false,
            hasMore: false,
            repositories: [{ name: 'studio/design-system', private: true }],
          });
        }
        if (path === '/gateways/local/v1/agents') {
          return Response.json([
            { id: 'mira', name: 'Mira', avatar: null, archived: false },
            { id: 'sam', name: 'Sam', avatar: null, archived: false },
          ]);
        }
        if (path === '/gateways/local/v1/local/plugins/github/accounts/github-work/tools') {
          expect(request.method).toBe('GET');
          return Response.json([
            { name: 'list_pull_requests', description: 'List open pull requests.' },
            { name: 'get_issue', description: 'Read an issue.' },
          ]);
        }
        expect(request.method).toBe('GET');
        if (path.endsWith('/defaults')) return Response.json({ effective: {} });
        if (path.endsWith('/web-search')) return Response.json({ providers: [] });
        if (path.endsWith('/media/live/options')) {
          return Response.json({ voices: {}, languages: [] });
        }
        return Response.json([]);
      }
      return originalFetch(input, init);
    };
    return () => {
      window.fetch = originalFetch;
      if (cloud || customOAuth) window.jian = originalBridge;
      if (detail) {
        useGatewaysStore.setState({ gateways: gatewayState });
        useWorkspaceStore.setState(workspaceState);
      }
    };
  },
} satisfies Meta;

export default meta;

export const CreateAndReadSkill: StoryObj<typeof meta> = {
  render: () => (
    <div className="flex h-dvh flex-col">
      <SkillsPage gatewayId="local" />
    </div>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'New skill' }));
    await userEvent.clear(canvas.getByRole('textbox', { name: 'SKILL.md' }));
    await userEvent.type(canvas.getByRole('textbox', { name: 'SKILL.md' }), markdown);
    await userEvent.click(canvas.getByRole('button', { name: 'Save skill' }));
    await userEvent.click(await canvas.findByRole('button', { name: /garden/i }));
    await expect(
      await canvas.findByRole('heading', { name: 'Before watering', level: 2 }),
    ).toBeInTheDocument();
    await expect(await canvas.findByText(/Water after checking the soil/)).toBeInTheDocument();
  },
};

export const ConnectMcp: StoryObj<typeof meta> = {
  render: () => (
    <div className="flex h-dvh flex-col">
      <PluginsPage gatewayId="local" />
    </div>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect MCP' }));
    const form = within(await screen.findByRole('dialog', { name: 'Connect an MCP server' }));
    await userEvent.type(form.getByRole('textbox', { name: 'Name' }), 'garden-tools');
    await userEvent.type(
      form.getByRole('textbox', { name: 'Streamable HTTP URL' }),
      'https://tools.example.com/mcp',
    );
    await userEvent.click(form.getByRole('button', { name: /^Connect$/ }));
    await expect(
      await canvas.findByRole('button', { name: 'Disconnect garden-tools' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  },
};

export const ConnectStdioMcp: StoryObj<typeof meta> = {
  render: () => <PluginsPage gatewayId="local" />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect MCP' }));
    const form = within(await screen.findByRole('dialog', { name: 'Connect an MCP server' }));
    await userEvent.click(form.getByRole('combobox', { name: /Transport/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'STDIO' }));
    await userEvent.type(form.getByRole('textbox', { name: 'Name' }), 'garden-tools');
    await userEvent.type(form.getByRole('textbox', { name: 'Command' }), 'node');
    await userEvent.type(form.getByRole('textbox', { name: /Arguments/ }), '[["server.mjs"]');
    await userEvent.click(form.getByRole('button', { name: /^Connect$/ }));
    await expect(
      await canvas.findByRole('button', { name: 'Disconnect garden-tools' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  },
};

export const ConnectRemoteMcpWithHeaders: StoryObj<typeof meta> = {
  render: () => <PluginsPage gatewayId="cloud-fixture" />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect MCP' }));
    const form = within(await screen.findByRole('dialog', { name: 'Connect an MCP server' }));
    await userEvent.type(form.getByRole('textbox', { name: 'Name' }), 'garden-tools');
    await userEvent.type(
      form.getByRole('textbox', { name: 'Streamable HTTP URL' }),
      'https://tools.example.com/mcp',
    );
    await userEvent.type(
      form.getByRole('textbox', { name: 'HTTP headers' }),
      '{{"Authorization":"Bearer fixture-token"}',
    );
    await userEvent.click(form.getByRole('button', { name: 'Connect' }));
    await expect(
      await canvas.findByRole('button', { name: 'Disconnect garden-tools' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  },
};

export const ConnectRemoteMcpWithOAuth: StoryObj<typeof meta> = {
  render: () => <PluginsPage gatewayId="cloud-fixture" />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect MCP' }));
    const form = within(await screen.findByRole('dialog', { name: 'Connect an MCP server' }));
    await expect(form.queryByRole('combobox', { name: /Transport/ })).not.toBeInTheDocument();
    await userEvent.click(form.getByRole('combobox', { name: /Authentication/ }));
    await expect(screen.queryByRole('option', { name: 'None' })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('option', { name: 'OAuth' }));
    await userEvent.type(form.getByRole('textbox', { name: 'Name' }), 'garden-tools');
    await userEvent.type(
      form.getByRole('textbox', { name: 'Streamable HTTP URL' }),
      'https://tools.example.com/mcp',
    );
    await userEvent.click(form.getByRole('button', { name: 'Continue with OAuth' }));
    await expect(
      await canvas.findByRole('button', { name: 'Disconnect garden-tools' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  },
};

export const OfficialPluginLogos: StoryObj<typeof meta> = {
  globals: { theme: 'dark' },
  render: () => (
    <div className="flex h-dvh flex-col">
      <Shell contentVeil={false}>
        <PluginsWorkspace
          gateways={[{ id: 'local', name: 'Local', kind: 'local' }]}
          onImport={() => {}}
          agents={[]}
          agentsPending={false}
          onStartExample={() => {}}
        />
      </Shell>
    </div>
  ),
  tags: ['!test'],
};

function PluginWorkspaceHarness() {
  const model = useWorkspaceShell(true);
  return (
    <div className="flex h-dvh flex-col">
      <button
        type="button"
        onClick={() => model.navigation.go({ kind: 'customize', section: 'plugins' })}
      >
        Open plugin catalog
      </button>
      <Shell contentVeil={false}>
        <WorkspacePages view={model.pageView}>
          <WorkspaceContent model={model} />
        </WorkspacePages>
      </Shell>
    </div>
  );
}

export const OfficialPluginDetailsAndDraft: StoryObj<typeof meta> = {
  render: () => <PluginWorkspaceHarness />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Open plugin catalog' }));
    await userEvent.click(await canvas.findByRole('button', { name: /^GitHub/ }));

    await userEvent.click(canvas.getByRole('button', { name: /GitHub App/ }));
    const app = within(await screen.findByRole('dialog', { name: 'GitHub App' }));
    await userEvent.click(app.getByRole('button', { name: 'List tools for github-work' }));
    await expect(await app.findByText('list_pull_requests')).toBeInTheDocument();
    await userEvent.type(app.getByRole('searchbox', { name: 'Search tools' }), 'issue');
    await expect(app.getByText('get_issue')).toBeInTheDocument();
    await expect(app.queryByText('list_pull_requests')).not.toBeInTheDocument();
    await userEvent.click(app.getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'GitHub App' })).not.toBeInTheDocument(),
    );

    const prompt =
      'Summarize the open pull requests in a repository, including their reviews and checks.';
    await userEvent.click(
      canvas.getByRole('button', { name: `Use example for GitHub: ${prompt}` }),
    );
    const chooser = within(await screen.findByRole('dialog', { name: 'Choose an agent' }));
    await userEvent.click(chooser.getByRole('button', { name: 'Choose Sam' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Choose an agent' })).toBeNull(),
    );
    const composer = await canvas.findByRole('textbox', { name: 'Message Sam' }, { timeout: 5000 });
    await expect(composer).toHaveValue(prompt);
    const footer = within(canvas.getByRole('region', { name: 'Conversation composer' }));
    const project = await footer.findByRole('button', {
      name: 'Sources: Add repositories',
    });
    await userEvent.click(project);
    await userEvent.click(await screen.findByRole('button', { name: 'GitHub repositories' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'studio/design-system Private' })).toBeVisible(),
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Sources', hidden: true }),
      ).not.toBeInTheDocument(),
    );
    await expect(footer.queryByRole('button', { name: /Gateway/ })).not.toBeInTheDocument();
    await expect(canvas.queryByRole('textbox', { name: 'Message Mira' })).not.toBeInTheDocument();
  },
};

export const PairPersonalWhatsApp: StoryObj<typeof meta> = {
  render: () => (
    <div className="flex h-dvh flex-col">
      <Shell contentVeil={false}>
        <PluginsWorkspace
          gateways={[{ id: 'local', name: 'Local', kind: 'local' }]}
          onImport={() => {}}
          agents={[
            {
              id: 'mira',
              name: 'Mira',
              avatar: null,
              gatewayId: 'local',
              gatewayName: 'Local',
            },
          ]}
          agentsPending={false}
          onStartExample={() => {}}
        />
      </Shell>
    </div>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /WhatsApp/ }));
    await expect(
      await canvas.findByRole('region', { name: 'Example requests' }),
    ).toBeInTheDocument();
    await expect(
      canvas.queryByRole('region', { name: 'Connected Accounts' }),
    ).not.toBeInTheDocument();
    await userEvent.click(await canvas.findByRole('button', { name: /^Connect$/ }));
    const connection = within(await screen.findByRole('dialog', { name: 'Connect WhatsApp' }));
    await waitFor(
      () => expect(connection.getByRole('img', { name: 'WhatsApp pairing code' })).toBeVisible(),
      { timeout: 5000 },
    );
    await userEvent.click(connection.getByRole('button', { name: /^Disconnect$/ }));
    await userEvent.click(
      connection.getByRole('button', { name: 'Disconnect and delete history' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Connect WhatsApp' })).toBeNull(),
    );
    await userEvent.click(await canvas.findByRole('button', { name: /^Connect$/ }));
    await waitFor(
      () => expect(screen.queryByRole('dialog', { name: 'Connect WhatsApp' })).toBeNull(),
      { timeout: 5000 },
    );
    const accounts = within(await canvas.findByRole('region', { name: 'Connected Accounts' }));
    await userEvent.click(accounts.getByRole('button', { name: /^Disconnect$/ }));
    const confirmation = within(
      await screen.findByRole('dialog', { name: 'Disconnect WhatsApp?' }),
    );
    await userEvent.click(
      confirmation.getByRole('button', { name: 'Disconnect and delete history' }),
    );
    await waitFor(() =>
      expect(canvas.queryByRole('region', { name: 'Connected Accounts' })).toBeNull(),
    );
  },
};

export const ConnectJianCloudAccounts: StoryObj<typeof meta> = {
  render: () => (
    <div className="flex h-dvh flex-col">
      <Shell contentVeil={false}>
        <PluginsWorkspace
          gateways={[{ id: 'local', name: 'Local', kind: 'local' }]}
          onImport={() => {}}
          agents={[]}
          agentsPending={false}
          onStartExample={() => {}}
        />
      </Shell>
    </div>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Sign in to Jian Cloud' }));
    const account = await screen.findByRole('dialog', { name: 'Jian Cloud account' });
    const login = within(account);
    await userEvent.click(await login.findByRole('button', { name: 'Continue with GitHub' }));
    await expect(await login.findByText('Finish signing in in your browser.')).toBeInTheDocument();
    await waitFor(() => expect(login.getByRole('button', { name: 'Sign out' })).toBeEnabled(), {
      timeout: 5000,
    });
    await userEvent.click(login.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(account).not.toBeInTheDocument());
    const providers = [
      ['GitHub', 'greenhouse', 'https://github.com/login/oauth/authorize?state=github-test'],
      ['Notion', 'Garden team', 'https://api.notion.com/v1/oauth/authorize?state=notion-test'],
    ] as const;
    for (const [provider, account, url] of providers) {
      await userEvent.click(
        await canvas.findByRole('button', { name: new RegExp(`^${provider}`) }),
      );
      await userEvent.click(canvas.getByRole('button', { name: /^Connect$/ }));
      const dialog = await screen.findByRole('dialog', { name: `Connect ${provider}` });
      const connection = within(dialog);
      await waitFor(() => expect(openCloudLink).toHaveBeenCalledWith(url));
      await userEvent.click(await connection.findByRole('button', { name: `Connect ${account}` }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      const accounts = within(await canvas.findByRole('region', { name: 'Jian Cloud accounts' }));
      await expect(accounts.getByText(account)).toBeVisible();
      await userEvent.click(accounts.getByRole('button', { name: 'Disconnect' }));
      const confirmation = await screen.findByRole('dialog', { name: 'Disconnect account' });
      const controls = within(confirmation);
      await userEvent.type(controls.getByRole('textbox'), account);
      await userEvent.click(controls.getByRole('button', { name: /^Disconnect$/ }));
      await waitFor(() => expect(confirmation).not.toBeInTheDocument());
      await expect(canvas.queryByRole('region', { name: 'Jian Cloud accounts' })).toBeNull();
      await userEvent.click(canvas.getByRole('button', { name: /^Plugins$/ }));
    }
    await userEvent.click(canvas.getByRole('button', { name: 'cloud-owner' }));
    const unlink = await screen.findByRole('dialog', { name: 'Jian Cloud account' });
    await userEvent.click(within(unlink).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(unlink).not.toBeInTheDocument());
    await expect(canvas.getByRole('button', { name: 'Sign in to Jian Cloud' })).toBeVisible();
  },
};
