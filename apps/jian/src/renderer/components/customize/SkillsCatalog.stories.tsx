import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { SkillsPage } from './SkillsPage';

const builtin = { name: 'coding', description: 'Work in a repository.', available: true };
const workspace = {
  name: 'release-checklist',
  description: 'Verify a release before shipping.',
  available: true,
  version: 1,
};
const markdown = '---\nname: coding\n---\n\n## Verify changes\n\n- Run the focused tests.';

const meta = {
  title: 'Workspace/Skills catalog',
  parameters: { layout: 'fullscreen' },
  beforeEach: ({ id }) => {
    const originalFetch = window.fetch;
    const paginated = id.endsWith('--find-workspace-skills-on-later-pages');
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (new URL(request.url).pathname !== '/gateways/local/v1/workspace/skills') {
        return originalFetch(input, init);
      }
      const body = await request.json();
      if (body.action === 'read') return Response.json({ ...builtin, markdown });
      return Response.json({
        skills: paginated && body.offset ? [workspace] : [],
        builtins: [builtin],
        nextOffset: paginated && !body.offset ? 30 : null,
      });
    };
    return () => {
      window.fetch = originalFetch;
    };
  },
} satisfies Meta;

export default meta;

const render = () => (
  <div className="flex h-dvh flex-col">
    <SkillsPage gatewayId="local" />
  </div>
);

export const BrowseBuiltInSkills: StoryObj<typeof meta> = {
  render,
  play: async ({ canvas }) => {
    const builtins = await canvas.findByRole('region', { name: 'Built-in skills' });
    await expect(
      canvas.queryByRole('region', { name: 'Workspace skills' }),
    ).not.toBeInTheDocument();
    const row = within(builtins).getByRole('button', { name: /^coding/i });
    await expect(window.getComputedStyle(row).borderTopWidth).toBe('0px');
    await userEvent.click(row);
    const reader = await canvas.findByRole('article', { name: 'Skill instructions' });
    await expect(window.getComputedStyle(reader).borderTopWidth).toBe('0px');
    await expect(
      within(reader).getByRole('heading', { name: 'Verify changes', level: 2 }),
    ).toBeInTheDocument();
    await expect(within(reader).getByRole('listitem')).toHaveTextContent('Run the focused tests.');
  },
};

export const FindWorkspaceSkillsOnLaterPages: StoryObj<typeof meta> = {
  render,
  play: async ({ canvas }) => {
    await canvas.findByRole('region', { name: 'Built-in skills' });
    await userEvent.type(canvas.getByRole('searchbox', { name: 'Search skills' }), 'release');
    await expect(canvas.queryByRole('region', { name: 'Built-in skills' })).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole('region', { name: 'Workspace skills' }),
    ).not.toBeInTheDocument();
    await expect(canvas.getByRole('status')).toHaveTextContent('results loaded so far');
    await userEvent.click(canvas.getByRole('button', { name: 'Load more skills' }));
    const workspaceSkills = await canvas.findByRole('region', { name: 'Workspace skills' });
    await expect(
      within(workspaceSkills).getByRole('button', { name: /release-checklist/i }),
    ).toBeInTheDocument();
    await expect(
      canvas.queryByRole('button', { name: 'Load more skills' }),
    ).not.toBeInTheDocument();
  },
};
