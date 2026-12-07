import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { openLink } from '../../platform/openExternalUrl';
import * as api from '../../platform/pluginsApi';
import { PageRoom, refusal } from '../../storybook/settings';
import { PluginsPage } from './PluginsPage';

let gateways = 0;
let held: ConnectorAccountView[] = [];
/** Lets a story's held-back read of the accounts answer. */
let releaseAccounts: () => void = () => undefined;

const installPage = 'https://github.com/apps/jian-fixture/installations/new?state=synthetic';

/** Connected in the browser: nothing to fill in here. */
const github: PluginView = {
  id: 'github',
  name: 'GitHub',
  description: 'Repositories, issues and pull requests for every agent.',
  tools: [
    { name: 'list_pulls', description: "Lists a repository's pull requests.", readOnly: true },
    { name: 'merge_pull', description: 'Merges a pull request.', readOnly: false },
  ],
  connectFields: [],
  connectMode: 'browser',
};

/** Connected with what its fields ask for. */
const tracker: PluginView = {
  id: 'tracker',
  name: 'Tracker',
  description: 'Tickets and boards for every agent.',
  tools: [{ name: 'list_tickets', description: 'Lists open tickets.', readOnly: true }],
  connectFields: [
    {
      key: 'apiKey',
      label: 'API key',
      secret: true,
      optional: false,
      help: 'Make one with access to the boards agents may use.',
      helpUrl: 'https://tracker.example.com/settings/keys',
    },
  ],
  connectMode: 'fields',
};

/** A plugin that is connected on a screen of its own has nothing to ask for, so it is not listed. */
const elsewhere: PluginView = {
  id: 'elsewhere',
  name: 'Elsewhere',
  description: 'Signs in on its own screen.',
  tools: [],
  connectFields: [],
  connectMode: 'fields',
};

const account = (extra: Partial<ConnectorAccountView> = {}): ConnectorAccountView => ({
  id: 'account-github',
  plugin: 'github',
  kind: 'app-installation',
  name: 'octo-fixture',
  scope: { type: 'shared' },
  overrides: [],
  state: 'active',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});

const openGitHub = async () => {
  await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
  return screen.findByRole('dialog');
};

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
    mocked(api.listPlugins).mockResolvedValue({ items: [github, tracker, elsewhere] });
    mocked(api.listPluginAccounts).mockImplementation(async () => held);
    mocked(api.connectPlugin).mockReset();
    mocked(api.connectPlugin).mockImplementation(async () => {
      held = [account({ id: 'account-tracker', plugin: 'tracker', kind: 'key', name: 'Boards' })];
      return held[0] as ConnectorAccountView;
    });
    mocked(api.startPluginConnect).mockReset();
    mocked(api.startPluginConnect).mockResolvedValue({
      openUrl: installPage,
      accountRef: 'ref-synthetic',
    });
    mocked(openLink).mockReset();
    mocked(openLink).mockResolvedValue();
    mocked(api.disconnectPlugin).mockReset();
    mocked(api.disconnectPlugin).mockImplementation(async (_url, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
  },
} satisfies Meta<typeof PluginsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Not connected yet: both plugins are available, and there is no Connected section. */
export const Available: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Available' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    await expect(within(group).getByText('Tracker')).toBeVisible();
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
    await expect(screen.queryByText(/Suspended on/)).toBeNull();
  },
};

/** Its service suspended the account: the listing and the dialog both say what that means. */
export const Suspended: Story = {
  beforeEach: () => {
    held = [account({ state: 'suspended' })];
  },
  play: async () => {
    const line = 'Suspended on GitHub: agents do not get its tools until it is resumed there.';
    const group = await screen.findByRole('region', { name: 'Connected' });
    await expect(within(group).getByText(line)).toBeVisible();
    await userEvent.click(within(group).getByRole('button', { name: /GitHub/ }));
    const dialog = await screen.findByRole('dialog');
    await expect(within(dialog).getByText(line)).toBeVisible();
    await expect(within(dialog).getByText('octo-fixture')).toBeVisible();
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

/** Its dialog lists the tools every agent gets, asks for nothing, and says the browser opens. */
export const ShowsItsTools: Story = {
  play: async () => {
    const dialog = await openGitHub();
    await expect(within(dialog).getByText('list_pulls')).toBeVisible();
    await expect(within(dialog).getByText('merge_pull')).toBeVisible();
    await expect(within(dialog).queryByRole('textbox')).toBeNull();
    await expect(within(dialog).getByText(/opens GitHub in your browser/)).toBeVisible();
    await expect(within(dialog).queryByRole('button', { name: /only some/i })).toBeNull();
  },
};

/**
 * Connect opens the page the gateway gave in the browser, then waits; the gateway finishes by
 * itself, so the panel never finishes it, and the new account turns the dialog to connected.
 */
export const ConnectsInTheBrowser: Story = {
  play: async ({ args }) => {
    const dialog = await openGitHub();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(api.startPluginConnect).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({ id: 'github', name: 'GitHub' }),
      ),
    );
    await waitFor(() => expect(openLink).toHaveBeenCalledWith(installPage));
    await expect(await within(dialog).findByRole('status')).toHaveTextContent(
      'Finish in your browser…',
    );

    // The person installs the app on GitHub; the gateway now has the account.
    held = [account()];
    await expect(
      await within(dialog).findByText('octo-fixture', undefined, { timeout: 6000 }),
    ).toBeVisible();
    await expect(within(dialog).queryByRole('status')).toBeNull();
    // The toast shows under the open dialog, so only its presence is asked.
    await expect(
      await screen.findByText('GitHub is connected as octo-fixture.'),
    ).toBeInTheDocument();
    await expect(api.connectPlugin).not.toHaveBeenCalled();
  },
};

/** The page can be opened again while waiting, and Cancel stops the wait. */
export const ReopensAndCancels: Story = {
  play: async () => {
    const dialog = await openGitHub();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Open the page again' }),
    );
    await expect(openLink).toHaveBeenCalledTimes(2);
    await expect(openLink).toHaveBeenLastCalledWith(installPage);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(await within(dialog).findByRole('button', { name: 'Connect' })).toBeVisible();
    await expect(within(dialog).queryByRole('status')).toBeNull();
  },
};

/** An account that was there before the connect started is not the one being waited for. */
export const WaitsForANewAccount: Story = {
  beforeEach: () => {
    held = [account({ id: 'account-first', name: 'first-org' })];
  },
  play: async () => {
    const dialog = await openGitHub();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect another' }));
    await within(dialog).findByRole('status');
    // Past one poll, the old account alone has not ended the wait.
    await new Promise((done) => setTimeout(done, 2_500));
    await expect(within(dialog).getByRole('status')).toHaveTextContent('Finish in your browser…');

    held = [...held, account({ id: 'account-second', name: 'second-org' })];
    await expect(
      await within(dialog).findByText('second-org', undefined, { timeout: 6000 }),
    ).toBeVisible();
    await expect(within(dialog).getByText('first-org')).toBeVisible();
    await expect(within(dialog).queryByRole('status')).toBeNull();
  },
};

/**
 * Until the accounts are read, one already there would pass for the new one: Connect waits for
 * them, and once they are in, that account does not end the wait.
 */
export const ConnectWaitsForTheAccounts: Story = {
  beforeEach: () => {
    held = [account({ id: 'account-first', name: 'first-org' })];
    const read = new Promise<void>((done) => {
      releaseAccounts = done;
    });
    mocked(api.listPluginAccounts).mockImplementation(async () => {
      await read;
      return held;
    });
  },
  play: async () => {
    const dialog = await openGitHub();
    await expect(within(dialog).getByRole('button', { name: 'Connect' })).toBeDisabled();
    await expect(api.startPluginConnect).not.toHaveBeenCalled();

    releaseAccounts();
    const button = await within(dialog).findByRole('button', { name: 'Connect another' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    await within(dialog).findByRole('status');
    await new Promise((done) => setTimeout(done, 2_500));
    await expect(within(dialog).getByRole('status')).toHaveTextContent('Finish in your browser…');
  },
};

/** The gateway would not start it: said in the dialog, and nothing opens. */
export const StartRefused: Story = {
  beforeEach: () => {
    mocked(api.startPluginConnect).mockRejectedValue(refusal(503, 'The relay cannot be reached.'));
  },
  play: async () => {
    const dialog = await openGitHub();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The relay cannot be reached.',
    );
    await expect(openLink).not.toHaveBeenCalled();
  },
};

/** A plugin with fields still connects with what they were filled with, in one go. */
export const ConnectsWithFields: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /Tracker/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('API key'), 'synthetic-key{Enter}');
    await waitFor(() =>
      expect(api.connectPlugin).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({ id: 'tracker', name: 'Tracker' }),
        { apiKey: 'synthetic-key' },
      ),
    );
    // Connected, the dialog says as whom, and asks for no key again.
    await expect(await within(dialog).findByText('Boards')).toBeVisible();
    await expect(within(dialog).queryByLabelText('API key')).toBeNull();
    await expect(api.startPluginConnect).not.toHaveBeenCalled();
  },
};

/** The service refused the key: it is said in the dialog, which stays. */
export const Refused: Story = {
  beforeEach: () => {
    mocked(api.connectPlugin).mockRejectedValue(refusal(400, 'Tracker answered 401: Bad key'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Tracker/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('API key'), 'wrong{Enter}');
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent('Bad key');
  },
};

export const Disconnects: Story = {
  beforeEach: () => {
    held = [account()];
  },
  play: async ({ args }) => {
    const dialog = await openGitHub();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Disconnect' }));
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

/** What connects on a screen of its own is not listed; what connects in the browser is. */
export const OnlyWhatConnectsHereIsListed: Story = {
  play: async () => {
    await screen.findByText('GitHub');
    await expect(screen.getByText('Tracker')).toBeVisible();
    await expect(screen.queryByText('Elsewhere')).toBeNull();
  },
};
