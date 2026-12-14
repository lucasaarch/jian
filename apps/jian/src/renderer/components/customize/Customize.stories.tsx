import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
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

const meta = {
  title: 'Workspace/Customize',
  parameters: { layout: 'fullscreen' },
  beforeEach({ id }) {
    const originalFetch = window.fetch;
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
    let servers: { name: string; transport: 'http'; officialPlugin?: string }[] = detail
      ? [{ name: 'github-work', transport: 'http', officialPlugin: 'github' }]
      : [];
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
      if (path === '/gateways/local/v1/local/plugins') return Response.json(officialPlugins);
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
            { id: 'mira', name: 'Mira', role: 'Research', avatar: null, archived: false },
            { id: 'sam', name: 'Sam', role: 'Engineering', avatar: null, archived: false },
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
      <PluginsPage local onImport={() => {}} />
    </div>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect MCP' }));
    await userEvent.type(canvas.getByRole('textbox', { name: 'Name' }), 'garden-tools');
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Streamable HTTP URL' }),
      'https://tools.example.com/mcp',
    );
    await userEvent.click(canvas.getByRole('button', { name: /^Connect$/ }));
    await expect(
      await canvas.findByRole('button', { name: 'Disconnect garden-tools' }),
    ).toBeInTheDocument();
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
  play: async ({ canvas, canvasElement }) => {
    const checkLogo = async (container: Element) => {
      await waitFor(() => {
        const image = container.querySelector('img');
        expect(image).not.toBeNull();
        expect(new URL(image?.currentSrc ?? location.href).origin).toBe(location.origin);
        expect(image?.naturalWidth).toBeGreaterThan(0);
      });
    };

    for (const { id, name } of officialPlugins) {
      const row = await canvas.findByRole('button', { name: new RegExp(name) });
      await checkLogo(row);
      const logo = row.querySelector('img');
      if (!logo) throw new Error('Plugin logo not found.');
      expect(getComputedStyle(logo).filter).toBe(id === 'atlassian' ? 'none' : 'invert(1)');
    }
    await userEvent.click(canvas.getByRole('button', { name: /GitHub/ }));
    await canvas.findByRole('heading', { name: 'GitHub' });
    await checkLogo(canvasElement);
  },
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
    await expect(canvas.getByRole('region', { name: 'Connected Accounts' })).toHaveTextContent(
      'github-work',
    );
    // The detail view fades in; mounting precedes visibility.
    await waitFor(() => expect(canvas.getByRole('region', { name: 'Information' })).toBeVisible());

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
    const composer = await canvas.findByRole('textbox', { name: 'Message Sam' });
    await expect(composer).toHaveValue(prompt);
    const footer = within(canvas.getByRole('region', { name: 'Conversation composer' }));
    const project = await footer.findByRole('button', {
      name: 'Sources: Add repositories',
    });
    expect(
      project.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(project);
    await userEvent.click(await screen.findByRole('button', { name: 'GitHub repositories' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'studio/design-system Private' })).toBeVisible(),
    );
    await userEvent.keyboard('{Escape}');
    await expect(footer.queryByRole('button', { name: /Gateway/ })).not.toBeInTheDocument();
    await expect(canvas.queryByRole('textbox', { name: 'Message Mira' })).not.toBeInTheDocument();
    // Axe should measure the composer after the incoming chat has finished fading in.
    await waitFor(() =>
      expect(composer.closest('[style*="opacity"]')).toHaveStyle({ opacity: '1' }),
    );
  },
};
