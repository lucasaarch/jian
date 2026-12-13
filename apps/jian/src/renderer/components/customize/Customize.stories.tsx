import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
import { PluginsPage } from './PluginsPage';
import { SkillsPage } from './SkillsPage';

const markdown =
  '---\nname: garden\ndescription: Check the soil\n---\n\n## Before watering\n\n- Check the soil.\n- Water after checking the soil.';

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
