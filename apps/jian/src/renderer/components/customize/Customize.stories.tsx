import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor } from 'storybook/test';
import type { OfficialPlugin } from '../../api/local-mcp';
import { Shell } from '../shell/Shell';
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
  beforeEach() {
    const originalFetch = window.fetch;
    let skills: { name: string; description: string; version: number; available: boolean }[] = [];
    let servers: { name: string; transport: 'http' }[] = [];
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
      return originalFetch(input, init);
    };
    return () => {
      window.fetch = originalFetch;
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
  render: () => (
    <div className="flex h-dvh flex-col">
      <Shell contentVeil={false}>
        <PluginsWorkspace
          gateways={[{ id: 'local', name: 'Local', kind: 'local' }]}
          onImport={() => {}}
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

    for (const { name } of officialPlugins) {
      await checkLogo(await canvas.findByRole('button', { name: new RegExp(name) }));
    }
    await userEvent.click(canvas.getByRole('button', { name: /GitHub/ }));
    await canvas.findByRole('heading', { name: 'GitHub' });
    await checkLogo(canvasElement);
  },
};
