import type { AgentSummary, InstalledPluginView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { mac } from '../../lib/platform';
import { onOpenThread } from '../../platform/desktop';
import { loadGatewaySetup } from '../../platform/gatewayApi';
import {
  getPluginInstall,
  listMarketplaces,
  listPluginInstalls,
} from '../../platform/marketplacesApi';
import { listMemories } from '../../platform/memoriesApi';
import { getPluginPage, listPluginAccounts, listPlugins } from '../../platform/pluginsApi';
import { listSkills, readSkill } from '../../platform/skillsApi';
import { useShellStore } from '../../stores/shellStore';
import { artifact, mockArtifacts } from '../../storybook/artifacts';
import { skill } from '../../storybook/skills';
import { mockTauri } from '../../storybook/tauri';
import { message, mockThreads, run, THREAD } from '../../storybook/threads';
import { AppShell } from './AppShell';

const mira: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: null,
  role: 'developer',
  instructions: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/App Shell',
  component: AppShell,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    mockThreads();
    useShellStore.setState({
      sidebarOpen: true,
      inspectorOpen: false,
      sidebarWidth: null,
      inspectorWidth: null,
    });
  },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <AppShell {...args} />
    </div>
  ),
  args: {
    onCreateAgent: fn(),
    gatewayUrl: 'http://example.test',
    agents: [
      mira,
      { ...mira, id: 'agent-synthetic-2', name: 'Theo', description: 'Keeps projects moving.' },
    ],
  },
} satisfies Meta<typeof AppShell>;

export default meta;

type Story = StoryObj<typeof meta>;

export const BackAndForward: Story = {
  args: {
    agents: ['Mira', 'Theo', 'Nova'].map((name, index) => ({
      ...mira,
      id: `agent-${index}`,
      name,
    })),
  },
  play: async ({ canvas }) => {
    const button = (name: string | RegExp) => canvas.getByRole('button', { name });
    const shows = async (name: string) =>
      expect(await canvas.findByRole('heading', { name })).toBeInTheDocument();
    await expect(button('Back')).toBeDisabled();
    // Still there with the sidebar away.
    await userEvent.click(button('Hide sidebar'));
    await expect(button('Back')).toBeVisible();
    await userEvent.click(button('Show sidebar'));
    await userEvent.click(button(/^Theo/));
    // Where it already is, it does not go again.
    await userEvent.click(button(/^Theo/));
    await userEvent.click(button('Back'));
    await shows('Mira');
    await expect(button('Back')).toBeDisabled();
    await userEvent.click(button('Forward'));
    await shows('Theo');
    await expect(button('Forward')).toBeDisabled();
    await userEvent.click(button('Back'));
    await userEvent.click(button(/^Nova/));
    // Somewhere new from the past: Theo is no longer ahead.
    await expect(button('Forward')).toBeDisabled();
    await fireEvent.keyDown(
      document,
      mac ? { key: '[', metaKey: true } : { key: 'ArrowLeft', altKey: true },
    );
    await shows('Mira');
  },
};

export const Entering: Story = { args: { entering: true } };

export const OpensPlugins: Story = {
  beforeEach: () => {
    mocked(listPlugins).mockResolvedValue({ items: [] });
    mocked(listPluginAccounts).mockResolvedValue([]);
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Customize' }));
    await expect(await canvas.findByRole('heading', { name: 'Plugins' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Customize' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(canvas.getByRole('button', { name: 'Agents' })).not.toHaveAttribute(
      'aria-current',
    );
    const nav = await canvas.findByRole('navigation', { name: 'Customize' });
    await expect(within(nav).getByRole('button', { name: 'Plugins' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  },
};

export const OpensSkillDetail: Story = {
  args: { initialPlace: 'skills' },
  beforeEach: () => {
    const report = skill();
    mocked(listSkills).mockResolvedValue({ items: [report], limit: 60 });
    mocked(readSkill).mockResolvedValue(report);
  },
  play: async ({ canvas }) => {
    await userEvent.type(await canvas.findByRole('searchbox', { name: 'Search skills' }), 'weekly');
    await userEvent.click(await canvas.findByRole('button', { name: 'weekly-report' }));
    await expect(await canvas.findByRole('heading', { name: 'weekly-report' })).toBeVisible();
    const crumb = await canvas.findByRole('navigation', { name: 'Breadcrumb' });
    await expect(within(crumb).getByText('weekly-report')).toHaveAttribute('aria-current', 'page');
    await expect(canvas.getByText('Start from the numbers.')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }));
    await expect(await canvas.findByRole('searchbox', { name: 'Search skills' })).toHaveValue(
      'weekly',
    );
  },
};

export const MacOS: Story = { beforeEach: () => void mockTauri('macos') };
export const Windows: Story = { beforeEach: () => void mockTauri('windows') };

/** Work of an agent is opened from under it, and Back leads home. */
export const OpensWork: Story = {
  beforeEach: () => {
    const { api } = mockThreads();
    mocked(api.listThreads).mockResolvedValue({
      items: [
        {
          id: 'work',
          seq: 9,
          kind: 'dm',
          title: 'Fix the import',
          origin: null,
          createdAt: '2026-01-01T00:00:00Z',
          lastMessageAt: null,
          parentThreadId: null,
          agents: [mira.id],
        },
      ],
      nextCursor: null,
    });
    mocked(api.listCurrentRuns).mockResolvedValue({
      items: [run('running', { threadId: 'work' })],
    });
    mocked(api.listMessages).mockImplementation(async (_url, id) => ({
      items: id === 'work' ? [message(1, 'agent', 'At it.', { threadId: 'work' })] : [],
      nextCursor: null,
    }));
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Fix the import/ }));
    // It comes in from nothing: found is not yet seen.
    await waitFor(() => expect(canvas.getByText('At it.')).toBeVisible());
    await waitFor(() => expect(canvas.getByText('Mira › Fix the import')).toBeVisible());
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(canvas.getByRole('heading', { name: 'Mira' })).toBeVisible());
  },
};

let opened: (place: { agentId: string; threadId: string }) => void = () => {};

/** What the system told of is where it leads: an agent's home by the agent, the rest by themselves. */
export const OpensWhatWasTold: Story = {
  beforeEach: () => {
    mockTauri('macos');
    mockThreads();
    mocked(onOpenThread).mockImplementation(async (open) => {
      opened = open;
      return () => {};
    });
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(onOpenThread).toHaveBeenCalled());
    const theo = 'agent-synthetic-2';
    opened({ agentId: theo, threadId: `${THREAD}-${theo}` });
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: /^Theo/ })).toHaveAttribute('aria-current', 'page'),
    );
    opened({ agentId: mira.id, threadId: 'elsewhere' });
    await waitFor(() => expect(canvas.getByText('Mira › Untitled')).toBeVisible());
  },
};

/** Back leads to what was open, however many pages of the settings were seen. */
export const SettingsAndBack: Story = {
  beforeEach: () => {
    mocked(loadGatewaySetup).mockResolvedValue({ agents: [mira], providers: [] });
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Theo/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Settings' }));
    const nav = await canvas.findByRole('navigation', { name: 'Settings' });
    await userEvent.click(within(nav).getByRole('button', { name: 'Providers' }));
    await expect(await canvas.findByRole('heading', { name: 'Providers' })).toBeVisible();
    await expect(within(nav).queryByRole('button', { name: 'Back' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }));
    await expect(await canvas.findByRole('heading', { name: 'General' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }));
    await expect(await canvas.findByRole('heading', { name: 'Theo' })).toBeVisible();
    await userEvent.keyboard(mac ? '{Meta>},{/Meta}' : '{Control>},{/Control}');
    await expect(await canvas.findByRole('heading', { name: 'General' })).toBeVisible();
  },
};

/** With every agent put away there is still a way to make one. */
export const Nobody: Story = {
  args: { agents: [] },
  beforeEach: () => {
    mocked(loadGatewaySetup).mockResolvedValue({ agents: [], providers: [] });
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Make an agent' }));
    await expect(args.onCreateAgent).toHaveBeenCalledOnce();
  },
};

/** An agent's settings are where its conversation was, beside the agents. */
export const ConfiguresAnAgent: Story = {
  beforeEach: () => {
    mocked(loadGatewaySetup).mockResolvedValue({ agents: [mira], providers: [] });
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Settings of Theo' }));
    await expect(await canvas.findByRole('textbox', { name: 'Name' })).toHaveValue('Theo');
    await expect(canvas.getByText('Theo › Settings')).toBeInTheDocument();
    await expect(canvas.getByRole('navigation', { name: 'Agents' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }));
    await expect(await canvas.findByRole('textbox', { name: /^Message/ })).toBeVisible();
  },
};

/** What an agent knows and does is a page each, of that agent, and Back leads to its settings. */
export const WhatAnAgentKnowsAndDoes: Story = {
  beforeEach: () => {
    mocked(loadGatewaySetup).mockResolvedValue({ agents: [mira], providers: [] });
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Settings of Theo' }));
    for (const name of ['Memories', 'Skills', 'Schedules']) {
      await userEvent.click(await canvas.findByRole('button', { name: new RegExp(`^${name}`) }));
      const page = await canvas.findByRole('heading', { name });
      // It comes in over what was there.
      await waitFor(() => expect(page).toBeVisible());
      // Out of the content of the page, and not out of the history.
      const back = within(page.closest('header') as HTMLElement).getByRole('button', {
        name: 'Theo',
      });
      await userEvent.click(back);
      await waitFor(() => expect(canvas.queryByRole('heading', { name })).toBeNull());
    }
    await expect(listMemories).toHaveBeenCalledWith(
      args.gatewayUrl,
      'agent-synthetic-2',
      expect.anything(),
    );
  },
};

/** From an agent's skills to all of them, which are the app's. */
export const ManagesSkills: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Settings of Mira' }));
    await userEvent.click(await canvas.findByRole('button', { name: /^Skills/ }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Manage skills' }));
    const nav = await canvas.findByRole('navigation', { name: 'Customize' });
    await expect(within(nav).getByRole('button', { name: 'Skills' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const make = await canvas.findByRole('button', { name: 'New skill' });
    await waitFor(() => expect(make).toBeVisible());
  },
};

/** All of them from the sidebar, one alone, and back to where the person was. */
export const Artifacts: Story = {
  beforeEach: () => {
    mockArtifacts([artifact({ title: 'Launch plan' })]);
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Artifacts' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Launch plan' }));
    await expect(await screen.findByRole('article', { name: 'Launch plan' })).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Open alone' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close artifact' }));
    await expect(await screen.findByRole('searchbox')).toBeVisible();
    // What was left is gone, and not only out of sight.
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /^Message/ })).toBeNull());
  },
};

/** An installed plugin of the Customize sidebar opens its page and stays selected there. */
export const OpensAnInstalledPlugin: Story = {
  // Its own gateway, so the plugins of the story before it are not what the cache answers with.
  args: { gatewayUrl: 'http://plugins-installed.test' },
  beforeEach: () => {
    mocked(listPlugins).mockResolvedValue({
      items: [
        {
          id: 'github',
          name: 'GitHub',
          description: 'Repositories, issues and pull requests.',
          connectMode: 'fields',
          tools: [],
          connectFields: [
            { key: 'token', label: 'Token', secret: true, optional: false, help: '', helpUrl: '' },
          ],
          skills: [],
        },
      ],
    });
    mocked(listPluginAccounts).mockResolvedValue([
      {
        id: 'account-github',
        plugin: 'github',
        kind: 'token',
        name: 'octo-fixture',
        scope: { type: 'shared' },
        state: 'active',
        overrides: [],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Customize' }));
    const nav = await canvas.findByRole('navigation', { name: 'Customize' });
    await userEvent.click(
      await within(nav).findByRole('button', { name: 'GitHub' }, { timeout: 4000 }),
    );
    await expect(await canvas.findByRole('heading', { name: 'GitHub' })).toBeVisible();
    await expect(within(nav).getByRole('button', { name: 'GitHub', hidden: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await userEvent.click(canvas.getByRole('button', { name: /^Back/ }));
    await expect(await canvas.findByRole('heading', { name: 'Plugins' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /^Forward/ }));
    await expect(await canvas.findByRole('heading', { name: 'GitHub' })).toBeVisible();
    await userEvent.click(within(nav).getByRole('button', { name: 'Plugins' }));
    await expect(await canvas.findByRole('heading', { name: 'Plugins' })).toBeVisible();
  },
};

/** The GitHub rail item opens its pull request inbox and its sidebar sections. */
export const GitHubPullRequestsSidebar: Story = {
  args: { gatewayUrl: 'http://github-pull-requests.test', initialPlace: 'github' },
  beforeEach: () => {
    mocked(listPluginAccounts).mockResolvedValue([
      {
        id: 'account-github',
        plugin: 'github',
        kind: 'installation',
        name: 'lucasaarch',
        scope: { type: 'shared' },
        state: 'active',
        overrides: [],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    mocked(getPluginPage).mockImplementation(async (_gateway, _plugin, _page, query) => {
      const account = {
        id: 'account-github',
        name: 'lucasaarch',
        data: query.pull
          ? {
              pull: {
                number: 42,
                title: 'feat(github): add pull request inbox',
                repository: 'lucasaarch/jian',
                author: 'lucasaarch',
                avatarUrl: 'https://avatars.githubusercontent.com/u/583231?v=4',
                state: 'open',
                draft: false,
                merged: false,
                body: '## What changed\n\nThis pull request adds a **native inbox** for reviewing changes without leaving Jian.\n\n### Included\n\n- Keep the review flow in Jian\n- Show repository context and status\n- Render the pull request description as Markdown\n\n> The GitHub installation remains the source of truth.\n\nSee the [review flow](https://docs.github.com/pull-requests) for context.',
                createdAt: '2026-12-08T10:00:00Z',
                updatedAt: '2026-12-08T12:00:00Z',
                head: { ref: 'feat/github-pull-request-inbox' },
                base: { ref: 'main' },
                additions: 52,
                deletions: 9,
                changedFiles: 4,
                reviewers: [],
                labels: [{ name: 'enhancement', color: 'a2eeef' }],
                activity: [
                  {
                    id: 'opened-42',
                    kind: 'opened',
                    author: 'lucasaarch',
                    avatarUrl: 'https://avatars.githubusercontent.com/u/583231?v=4',
                    createdAt: '2026-12-08T10:00:00Z',
                  },
                  {
                    id: 'comment-42',
                    kind: 'comment',
                    author: 'lucasaarch',
                    avatarUrl: 'https://avatars.githubusercontent.com/u/583231?v=4',
                    createdAt: '2026-12-08T11:00:00Z',
                    body: 'A sample activity comment with **Markdown** support.\n\n- First point\n- Second point',
                  },
                  {
                    id: 'commits-42',
                    kind: 'commits',
                    author: 'lucasaarch',
                    createdAt: '2026-12-08T12:00:00Z',
                    count: 3,
                  },
                ],
              },
            }
          : {
              sections: {
                authored: [
                  {
                    number: 42,
                    title: 'feat(github): add pull request inbox',
                    url: 'https://github.com/lucasaarch/jian/pull/42',
                    repository: 'lucasaarch/jian',
                    author: 'Lucas Arch',
                    avatarUrl: 'https://avatars.githubusercontent.com/u/583231?v=4',
                    updatedAt: '2026-12-08T12:00:00Z',
                    state: 'open',
                    draft: false,
                    merged: false,
                  },
                ],
                'my-review': [],
                'team-review': [],
              },
            },
      };
      return { identity: 'lucasaarch', accounts: [account] };
    });
  },
};

export const OpensAnInstalledMarketplacePlugin: Story = {
  args: { gatewayUrl: 'http://installed-marketplace.test', initialPlace: 'plugins' },
  beforeEach: () => {
    const plugin: InstalledPluginView = {
      id: 'install-notes',
      name: 'field-notes',
      marketplaceId: null,
      marketplaceName: 'Field tools',
      marketplaceRepo: 'fictional/field-tools',
      marketplaceRef: null,
      sourceRepo: 'fictional/field-tools',
      sourceCommit: 'a'.repeat(40),
      bundleHash: 'b'.repeat(64),
      display: {
        displayName: 'Field Notes',
        description: 'Organizes notes from the field.',
        author: 'Field Tools',
        version: '1.0.0',
        homepage: null,
        examples: [
          'Summarize my field notes from the last site visit.',
          'Turn these field observations into a checklist for the next visit.',
        ],
      },
      skills: [],
      servers: [],
      updateAvailable: false,
      installedAt: mira.createdAt,
      updatedAt: mira.updatedAt,
    };
    mocked(listPlugins).mockResolvedValue({ items: [] });
    mocked(listPluginAccounts).mockResolvedValue([]);
    mocked(listMarketplaces).mockResolvedValue({ available: true, items: [] });
    mocked(listPluginInstalls).mockResolvedValue({ items: [plugin] });
    mocked(getPluginInstall).mockResolvedValue({
      plugin,
      bundle: {
        name: plugin.name,
        display: plugin.display,
        skills: [],
        servers: [],
        unsupported: [],
        hash: plugin.bundleHash,
        installable: true,
      },
    });
  },
  play: async ({ canvas }) => {
    const sidebar = await canvas.findByRole('navigation', { name: 'Customize' });
    const installed = await within(sidebar).findByRole('button', { name: 'Field Notes' });
    await userEvent.click(installed);
    await expect(await canvas.findByRole('heading', { name: 'Field Notes' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Installed' })).toBeDisabled();
    await expect(installed).toHaveAttribute('aria-current', 'page');
  },
};
