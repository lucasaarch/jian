import type { InstalledPluginView, MarketplaceView, PluginPreview } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { GatewayError } from '../../platform/gatewayApi';
import * as api from '../../platform/marketplacesApi';
import { closed, PageRoom } from '../../storybook/settings';
import { Shell } from '../shell/Shell';
import { MarketplaceBrowser } from './MarketplaceBrowser';

let gateways = 0;
const repo = 'fixture-labs/agent-plugins';
const marketplace: MarketplaceView = {
  id: 'marketplace-one',
  repo,
  reference: null,
  name: 'Agent plugins',
  displayName: 'Agent plugins',
  commit: 'a'.repeat(40),
  lastError: null,
  fetchedAt: '2026-12-06T12:00:00Z',
  entries: [
    {
      name: 'research',
      description: 'Research helper',
      category: 'Research',
      icon: null,
      installable: true,
      unavailableReason: null,
      installId: null,
      updateAvailable: false,
    },
  ],
};
const preview: PluginPreview = {
  marketplaceId: marketplace.id,
  entry: 'research',
  marketplaceCommit: 'a'.repeat(40),
  sourceRepo: repo,
  sourceCommit: 'b'.repeat(40),
  installId: null,
  bundle: {
    name: 'research',
    display: {
      displayName: 'Research',
      description: 'Search and summarize sources.',
      author: null,
      homepage: null,
      version: null,
      examples: [
        'Find recent research about passkeys and summarize the strongest sources.',
        'Compare two sources about browser privacy and link to both.',
        'Search for the latest guidance on secure account recovery.',
      ],
    },
    skills: [
      {
        name: 'summarize',
        files: [
          {
            path: 'SKILL.md',
            text: '---\nname: summarize\ndescription: Skill metadata stays hidden.\n---\n\n# Summarize\n\nSummarize trustworthy sources.',
          },
        ],
        mentions: [],
        withoutCounterpart: [],
      },
    ],
    servers: [],
    unsupported: [],
    hash: 'c'.repeat(64),
    installable: true,
  },
};
const stalePreview: PluginPreview = {
  ...preview,
  bundle: {
    ...preview.bundle,
    servers: [
      {
        name: 'research-api',
        url: 'https://api.example.test/mcp',
        headers: [],
        auth: { type: 'apiKey', scheme: 'bearer', header: null },
        fields: [{ key: 'api_key', label: 'API key', secret: true, default: null }],
      },
    ],
  },
};
const mixedPreview: PluginPreview = {
  ...preview,
  bundle: {
    ...preview.bundle,
    servers: [
      {
        name: 'research-api',
        url: 'https://api.example.test/mcp',
        headers: [],
        auth: { type: 'mixed', scheme: 'bearer', header: null, clientId: 'fixture-client' },
        fields: [{ key: 'api_key', label: 'API key', secret: true, default: null }],
      },
    ],
  },
};
const oauthPreview: PluginPreview = {
  ...preview,
  bundle: {
    ...preview.bundle,
    servers: [
      {
        name: 'oauth-api',
        url: 'https://api.example.test/mcp',
        headers: [],
        auth: { type: 'oauth', clientId: 'fixture-client' },
        fields: [],
      },
    ],
  },
};
const unsupportedPreview: PluginPreview = {
  ...preview,
  bundle: {
    ...preview.bundle,
    installable: false,
    unsupported: [
      { kind: 'command', name: 'deploy', reason: 'Jian does not run plugin commands.' },
    ],
  },
};
const manySkillsPreview: PluginPreview = {
  ...preview,
  bundle: {
    ...preview.bundle,
    skills: Array.from({ length: 60 }, (_, index) => {
      const name = `skill-${index + 1}`;
      return {
        ...preview.bundle.skills[0],
        name,
        files: [
          {
            path: 'SKILL.md',
            text: `---\nname: ${name}\ndescription: Example skill ${index + 1}.\n---\nSkill preview.`,
          },
        ],
      };
    }),
  },
};
const installed: InstalledPluginView = {
  id: 'install-fixture',
  name: 'research',
  marketplaceId: marketplace.id,
  marketplaceName: marketplace.displayName ?? marketplace.name ?? 'Agent plugins',
  marketplaceRepo: repo,
  marketplaceRef: null,
  sourceRepo: repo,
  sourceCommit: 'd'.repeat(40),
  bundleHash: 'e'.repeat(64),
  display: preview.bundle.display,
  skills: ['summarize'],
  servers: [],
  updateAvailable: false,
  installedAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const meta = {
  title: 'Components/Plugins/Marketplace Browser',
  component: MarketplaceBrowser,
  args: { url: '' },
  decorators: [
    (Story) => (
      <PageRoom>
        <Story />
      </PageRoom>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.url = `http://marketplaces-${gateways}.test`;
    mocked(api.listMarketplaces).mockResolvedValue({ available: true, items: [marketplace] });
    mocked(api.previewMarketplacePlugin).mockResolvedValue(preview);
    mocked(api.addMarketplace).mockResolvedValue(marketplace);
    mocked(api.installMarketplacePlugin).mockReset().mockResolvedValue(installed);
    return closed();
  },
} satisfies Meta<typeof MarketplaceBrowser>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AddMarketplace: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add marketplace' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'GitHub repository' }),
      'fixture-labs/extra',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await expect(api.addMarketplace).toHaveBeenCalledWith(args.url, 'fixture-labs/extra');
  },
};

export const InspectPlugin: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Research helper/ }));
    await waitFor(() => expect(screen.getByText('Skill: summarize')).toBeVisible());
    await userEvent.click(screen.getByRole('button', { name: 'Install plugin' }));
    await expect(api.installMarketplacePlugin).toHaveBeenCalled();
  },
};

export const SkillPreviewOpensInInspector: Story = {
  args: { marketplaceId: marketplace.id, pluginName: 'research' },
  decorators: [
    (Story) => (
      <Shell>
        <Story />
      </Shell>
    ),
  ],
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Summarize/ }));
    const inspector = await screen.findByRole('complementary', { name: 'Inspector' });
    await expect(inspector).toBeVisible();
    await expect(inspector.querySelector('[aria-hidden="true"]')).not.toBeNull();
    await expect(within(inspector).getByRole('heading', { name: 'Summarize' })).toBeVisible();
    await expect(
      within(inspector).queryByText('Skill metadata stays hidden.'),
    ).not.toBeInTheDocument();
    await expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.type(
      within(inspector).getByRole('textbox', { name: 'Search skill' }),
      'sources',
    );
    await expect(within(inspector).getByText('1/1')).toBeVisible();
    await userEvent.click(within(inspector).getByRole('button', { name: 'Close skill preview' }));
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull(),
    );
  },
};

export const ManySkillsArePaginated: Story = {
  beforeEach: () => {
    mocked(api.previewMarketplacePlugin).mockResolvedValue(manySkillsPreview);
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Research helper/ }));
    await expect(await screen.findByText('Skill 25')).toBeVisible();
    await expect(screen.queryByText('Skill 26')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View 25 more skills' }));
    await expect(await screen.findByText('Skill 26')).toBeVisible();
  },
};

export const MarketplaceEntriesAreGroupedBySource: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Agent plugins' });
    await expect(within(group).getByRole('button', { name: /Research helper/ })).toBeVisible();
    await expect(screen.queryByRole('button', { name: /Refresh/ })).not.toBeInTheDocument();
    await expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  },
};

export const StalePreviewKeepsSecretAndOffersReload: Story = {
  beforeEach: () => {
    mocked(api.previewMarketplacePlugin)
      .mockResolvedValueOnce(stalePreview)
      .mockResolvedValue({
        ...stalePreview,
        bundle: { ...stalePreview.bundle, hash: 'f'.repeat(64) },
      });
    mocked(api.installMarketplacePlugin).mockRejectedValue(
      Object.assign(new Error('The marketplace changed. Reload the preview.'), { status: 409 }),
    );
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /Research helper/ }));
    const key = await screen.findByLabelText('API key');
    await expect(key).toHaveAttribute('type', 'password');
    await userEvent.type(key, 'synthetic-secret');
    await userEvent.click(screen.getByRole('button', { name: 'Install plugin' }));
    await expect(await screen.findByRole('alert')).toHaveTextContent('marketplace changed');
    await expect(key).toHaveValue('synthetic-secret');
    const callsBeforeReload = mocked(api.previewMarketplacePlugin).mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Reload preview' }));
    await waitFor(() =>
      expect(api.previewMarketplacePlugin).toHaveBeenCalledTimes(callsBeforeReload + 1),
    );
    await expect(screen.getByLabelText('API key')).toHaveValue('synthetic-secret');
    await expect(api.installMarketplacePlugin).toHaveBeenCalledWith(
      args.url,
      marketplace.id,
      'research',
      expect.objectContaining({ values: { 'research-api': { api_key: 'synthetic-secret' } } }),
    );
  },
};

export const MixedAuthenticationRequiresTheChosenCredential: Story = {
  beforeEach: () => {
    mocked(api.previewMarketplacePlugin).mockResolvedValue(mixedPreview);
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /Research helper/ }));
    const useKey = await screen.findByRole('button', { name: 'Use API key' });
    await userEvent.click(useKey);
    const installButton = screen.getByRole('button', { name: 'Install plugin' });
    await expect(installButton).toBeDisabled();
    await userEvent.type(screen.getByLabelText('API key'), 'synthetic-api-key');
    await expect(installButton).toBeEnabled();
    await userEvent.click(installButton);
    await expect(api.installMarketplacePlugin).toHaveBeenCalledWith(
      args.url,
      marketplace.id,
      'research',
      expect.objectContaining({
        auth: { 'research-api': 'apiKey' },
        values: { 'research-api': { api_key: 'synthetic-api-key' } },
      }),
    );
  },
};

export const OAuthServerStartsMcpSignIn: Story = {
  args: {
    flow: { add: fn(), actionsOf: fn(() => []), signIn: fn() },
  },
  beforeEach: ({ args }) => {
    const signIn = fn();
    mocked(api.previewMarketplacePlugin).mockResolvedValue(oauthPreview);
    mocked(api.installMarketplacePlugin).mockResolvedValue({
      ...installed,
      servers: [{ server: 'oauth-api', accountId: 'account-oauth', needsSignIn: true }],
    });
    args.flow = { add: fn(), actionsOf: fn(() => []), signIn };
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /Research helper/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Install plugin' }));
    await expect(args.flow?.signIn).toHaveBeenCalledWith('account-oauth', 'oauth-api');
  },
};

export const UnsupportedPluginCannotInstall: Story = {
  beforeEach: () => {
    mocked(api.previewMarketplacePlugin).mockResolvedValue(unsupportedPreview);
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Research helper/ }));
    await waitFor(() =>
      expect(
        screen.getByText('Unsupported command deploy: Jian does not run plugin commands.'),
      ).toBeVisible(),
    );
    await expect(screen.getByRole('button', { name: 'Install plugin' })).toBeDisabled();
  },
};

export const NoCloudRelay: Story = {
  beforeEach: () => {
    mocked(api.listMarketplaces).mockResolvedValue({ available: false, items: [] });
  },
  play: async () => {
    await expect(
      await screen.findByText(/Sign in to a Jian Cloud account to browse marketplaces/),
    ).toBeVisible();
  },
};

export const MarketplaceLoadFailure: Story = {
  beforeEach: () => {
    mocked(api.listMarketplaces).mockRejectedValue(new Error('Cloud is unavailable.'));
  },
  play: async () => {
    await expect(
      await screen.findByText('Could not load marketplaces. Check the gateway and try again.'),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.listMarketplaces).toHaveBeenCalledTimes(2));
  },
};

export const MarketplaceLoadNeedsGatewayUpdate: Story = {
  beforeEach: () => {
    mocked(api.listMarketplaces).mockRejectedValue(
      new GatewayError('The gateway returned HTTP 404.', 404),
    );
  },
  play: async () => {
    await expect(
      await screen.findByText('This gateway may need an update to show marketplace plugins.'),
    ).toBeVisible();
    await expect(screen.queryByText('The gateway returned HTTP 404.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.listMarketplaces).toHaveBeenCalledTimes(2));
  },
};

export const AddMarketplaceFailure: Story = {
  beforeEach: () => {
    mocked(api.addMarketplace).mockRejectedValue(new Error('Repository was not found.'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add marketplace' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'GitHub repository' }),
      'missing/repo',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await expect(await screen.findByRole('alert')).toHaveTextContent('Repository was not found.');
  },
};
