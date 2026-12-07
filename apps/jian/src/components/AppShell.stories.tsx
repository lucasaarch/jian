import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { mac } from '../lib/platform';
import { onOpenThread } from '../platform/desktop';
import { loadGatewaySetup } from '../platform/gatewayApi';
import { listMemories } from '../platform/memoriesApi';
import { listPluginAccounts, listPlugins } from '../platform/pluginsApi';
import { useShellStore } from '../stores/shellStore';
import { artifact, mockArtifacts } from '../storybook/artifacts';
import { mockTauri } from '../storybook/tauri';
import { message, mockThreads, run, THREAD } from '../storybook/threads';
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
    await userEvent.click(within(nav).getByRole('button', { name: 'Back' }));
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
