import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/pluginsApi';
import { PageRoom, refusal } from '../../storybook/settings';
import { PluginsPage } from './PluginsPage';

let gateways = 0;
let held: ConnectorAccountView[] = [];

const github: PluginView = {
  id: 'github',
  name: 'GitHub',
  description: 'Repositories, issues and pull requests for every agent.',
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
};

/** A plugin that is connected on a page of its own has nothing to fill in, so it is not listed. */
const elsewhere: PluginView = {
  id: 'elsewhere',
  name: 'Elsewhere',
  description: 'Signs in on its own page.',
  tools: [],
  connectFields: [],
};

const account = (extra: Partial<ConnectorAccountView> = {}): ConnectorAccountView => ({
  id: 'account-github',
  plugin: 'github',
  kind: 'token',
  name: 'octo-fixture',
  scope: { type: 'shared' },
  overrides: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});

const meta = {
  title: 'Components/Plugins/Plugins Page',
  component: PluginsPage,
  args: { gatewayUrl: '' },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <PageRoom>
        <Story />
      </PageRoom>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://plugins-${gateways}.test`;
    held = [];
    mocked(api.listPlugins).mockResolvedValue({ items: [github, elsewhere] });
    mocked(api.listPluginAccounts).mockImplementation(async () => held);
    mocked(api.connectPlugin).mockReset();
    mocked(api.connectPlugin).mockImplementation(async () => {
      held = [account()];
      return held[0] as ConnectorAccountView;
    });
    mocked(api.disconnectPlugin).mockReset();
    mocked(api.disconnectPlugin).mockImplementation(async (_url, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
  },
} satisfies Meta<typeof PluginsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Not connected yet: GitHub is available, and there is no Connected section. */
export const Available: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Available' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    await expect(screen.queryByRole('region', { name: 'Connected' })).toBeNull();
  },
};

export const Connected: Story = {
  beforeEach: () => {
    held = [account()];
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Connected' });
    await expect(within(group).getByText('Connected', { selector: 'span' })).toBeVisible();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(api.listPlugins).mockRejectedValue(new Error('the gateway is away'));
  },
  play: async () => {
    const said = await screen.findByText('the gateway is away', undefined, { timeout: 4000 });
    await expect(said).toBeVisible();
  },
};

export const Searches: Story = {
  play: async () => {
    await screen.findByText('GitHub');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search plugins' }), 'zzz');
    await expect(await screen.findByText('No plugin matches.')).toBeVisible();
  },
};

/** Its dialog lists the tools every agent gets, and asks for the token and nothing about agents. */
export const ShowsItsTools: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const dialog = await screen.findByRole('dialog');
    await expect(within(dialog).getByText('list_pulls')).toBeVisible();
    await expect(within(dialog).getByText('merge_pull')).toBeVisible();
    await expect(within(dialog).queryByRole('button', { name: /only some/i })).toBeNull();
  },
};

export const Connects: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      within(dialog).getByLabelText('Personal access token'),
      'ghp_synthetic-token{Enter}',
    );
    await waitFor(() =>
      expect(api.connectPlugin).toHaveBeenCalledWith(
        args.gatewayUrl,
        { id: 'github', name: 'GitHub' },
        { token: 'ghp_synthetic-token' },
      ),
    );
    // Connected, the dialog says as whom, and asks for no token again.
    await expect(await within(dialog).findByText('octo-fixture')).toBeVisible();
    await expect(within(dialog).queryByLabelText('Personal access token')).toBeNull();
  },
};

/** GitHub refused the token: it is said in the dialog, which stays. */
export const Refused: Story = {
  beforeEach: () => {
    mocked(api.connectPlugin).mockRejectedValue(
      refusal(400, 'GitHub answered 401: Bad credentials'),
    );
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      within(dialog).getByLabelText('Personal access token'),
      'ghp_wrong{Enter}',
    );
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent('Bad credentials');
  },
};

export const Disconnects: Story = {
  beforeEach: () => {
    held = [account()];
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    await userEvent.click(
      await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Disconnect' }),
    );
    const ask = await screen.findByRole('dialog', { name: 'Disconnect GitHub?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() =>
      expect(api.disconnectPlugin).toHaveBeenCalledWith(args.gatewayUrl, 'account-github'),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Connected' })).toBeNull());
  },
};

/** An account made for some agents only does not turn the plugin on for every agent. */
export const AccountsForSomeAgentsDoNotCount: Story = {
  beforeEach: () => {
    held = [account({ id: 'some', scope: { type: 'agents', agents: ['a'] } })];
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Available' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    await expect(screen.queryByRole('region', { name: 'Connected' })).toBeNull();
  },
};

/** What connects on a page of its own is not asked for here. */
export const OnlyWhatTakesFieldsIsListed: Story = {
  play: async () => {
    await screen.findByText('GitHub');
    await expect(screen.queryByText('Elsewhere')).toBeNull();
  },
};
