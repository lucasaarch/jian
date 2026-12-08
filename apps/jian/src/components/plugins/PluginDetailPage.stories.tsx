import type { AgentSummary, ConnectorAccountView, PluginView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, within } from 'storybook/test';
import { PageRoom } from '../../storybook/settings';
import { Shell } from '../shell/Shell';
import { PluginDetailPage } from './PluginDetailPage';

const github: PluginView = {
  id: 'github',
  name: 'GitHub',
  description: 'Repositories, issues and pull requests for every agent.',
  connectMode: 'fields',
  tools: [
    { name: 'list_pulls', description: "Lists a repository's pull requests.", readOnly: true },
    { name: 'merge_pull', description: 'Merges a pull request.', readOnly: false },
  ],
  connectFields: [
    {
      key: 'token',
      label: 'Personal access token',
      secret: true,
      optional: false,
      help: 'Make one with access to the repositories agents may use.',
      helpUrl: 'https://github.com/settings/personal-access-tokens/new',
    },
  ],
  skills: [],
};

const linear: PluginView = {
  id: 'linear',
  name: 'Linear',
  description: 'Issues, projects and teams for every agent.',
  connectMode: 'browser',
  tools: [{ name: 'list_issues', description: 'Lists issues.', readOnly: true }],
  connectFields: [],
  skills: [],
};

const account: ConnectorAccountView = {
  id: 'account-linear',
  plugin: 'linear',
  kind: 'workspace',
  name: 'Northwind',
  scope: { type: 'shared' },
  state: 'active',
  overrides: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const agent: AgentSummary = {
  id: 'agent-research',
  name: 'Researcher',
  description: 'Finds answers and explains the evidence.',
  avatar: null,
  role: 'Researcher',
  instructions: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/Plugins/Plugin Detail Page',
  component: PluginDetailPage,
  args: {
    plugin: github,
    accounts: [],
    fields: { busy: false, error: null, onConnect: fn() },
    browser: {
      phase: 'idle',
      ready: true,
      starting: false,
      error: null,
      onStart: fn(),
      onReopen: fn(),
      onCancel: fn(),
    },
    onBack: fn(),
    onDisconnect: fn(),
    onRenameAccount: fn(async () => {}),
    renaming: false,
    agents: [agent],
    onStartExample: fn(),
  },
  decorators: [
    (Story) => (
      <PageRoom>
        <Shell>
          <Story />
        </Shell>
      </PageRoom>
    ),
  ],
} satisfies Meta<typeof PluginDetailPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NeedsConnection: Story = {
  play: async ({ canvas, args }) => {
    await expect(await canvas.findByRole('heading', { name: 'GitHub' })).toBeVisible();
    await expect(canvas.getByRole('region', { name: 'Applications' })).toBeVisible();
    await expect(canvas.getByRole('img', { name: 'Official Jian integration' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Connect' }));
    await expect(await canvas.findByRole('dialog', { name: 'Connect GitHub' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Plugins' }));
    await expect(args.onBack).toHaveBeenCalledOnce();
  },
};

export const FiltersApplicationTools: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /GitHub App/ }));
    const dialog = await canvas.findByRole('dialog', { name: 'GitHub App' });
    await userEvent.type(
      within(dialog).getByRole('searchbox', { name: 'Search tools' }),
      'list_pulls',
    );
    await expect(await within(dialog).findByText('list_pulls')).toBeVisible();
    await expect(within(dialog).queryByText('merge_pull')).toBeNull();
  },
};

export const Connected: Story = {
  args: { plugin: linear, accounts: [account] },
  play: async ({ canvas, args }) => {
    await expect(await canvas.findByText('Northwind')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'More actions for Northwind' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));
    await expect(args.onDisconnect).toHaveBeenCalledWith(account);
  },
};

export const LinearInformation: Story = {
  args: { plugin: linear, accounts: [] },
};
