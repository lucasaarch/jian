import type { ProviderAccountSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as gateway from '../../platform/gatewayApi';
import { listMachines } from '../../platform/machinesApi';
import { useShellStore } from '../../stores/shellStore';
import { useThemeStore } from '../../stores/themeStore';
import { mockThreads, account as models } from '../../storybook/threads';
import { Shell } from '../shell/Shell';
import { Settings } from './Settings';

const account = (extra: Partial<ProviderAccountSummary>): ProviderAccountSummary => ({
  id: 'account-1',
  provider: 'anthropic',
  mode: 'subscription',
  label: 'Personal plan',
  baseUrl: null,
  active: true,
  hasKey: true,
  needsLogin: false,
  createdAt: '2026-01-01T00:00:00Z',
  ...extra,
});

// Each story its own gateway: what one left in the cache is not the next one's.
let gateways = 0;

const more = async (group: HTMLElement, account: string) => {
  await userEvent.click(
    await within(group).findByRole('button', { name: `More about ${account}` }),
  );
  // Seen before it can be pressed: while it opens it takes no pointer.
  await waitFor(() => {
    const menu = screen.getByRole('menu');
    expect(menu).toBeVisible();
    for (let part: Element | null = menu; part; part = part.parentElement)
      expect(getComputedStyle(part).pointerEvents).not.toBe('none');
  });
};

const choose = async (group: HTMLElement, account: string, action: string) => {
  await more(group, account);
  await userEvent.click(screen.getByRole('menuitem', { name: action }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};

const meta = {
  title: 'Components/Settings',
  component: Settings,
  parameters: { layout: 'fullscreen' },
  args: {
    gatewayUrl: '',
    mode: 'local',
    page: 'general',
    onGo: fn(),
    onBack: fn(),
  },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <Settings {...args} />
      </Shell>
    </div>
  ),
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://settings-${gateways}.test`;
    useShellStore.setState({ sidebarOpen: true, sidebarWidth: null, inspectorWidth: null });
    mockThreads();
    mocked(listMachines).mockClear();
    mocked(gateway.loadGatewaySetup).mockResolvedValue({
      agents: [],
      providers: [
        account({}),
        account({ id: 'account-2', label: 'Work key', mode: 'api', active: false }),
        account({ id: 'account-3', label: 'ChatGPT', provider: 'openai', needsLogin: true }),
      ],
    });
    mocked(gateway.readProviderUsage).mockResolvedValue({
      provider: 'anthropic',
      status: 'available',
      fiveHour: { usedPercent: 41.6, resetsAt: 1_767_225_600 },
      weekly: { usedPercent: 12, resetsAt: null },
    });

    mocked(gateway.revokeProvider).mockResolvedValue(null);
    mocked(gateway.activateProvider).mockResolvedValue(account({}));
    mocked(gateway.renameProvider).mockResolvedValue(account({}));
  },
} satisfies Meta<typeof Settings>;

export default meta;
type Story = StoryObj<typeof meta>;

export const General: Story = {
  play: async ({ args }) => {
    const before = useThemeStore.getState().choice;
    await userEvent.click(await screen.findByRole('button', { name: 'Dark' }));
    await expect(useThemeStore.getState().choice).toBe('dark');
    await expect(localStorage.getItem('jian-theme')).toBe('dark');
    // The system's is followed by keeping none.
    await userEvent.click(screen.getByRole('button', { name: 'System' }));
    await expect(localStorage.getItem('jian-theme')).toBeNull();
    useThemeStore.getState().choose(before);

    const nav = screen.getByRole('navigation', { name: 'Settings' });
    await expect(within(nav).getByRole('button', { name: 'General' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await userEvent.click(within(nav).getByRole('button', { name: 'Providers' }));
    await expect(args.onGo).toHaveBeenLastCalledWith('providers');
    await userEvent.click(within(nav).getByRole('button', { name: 'Back' }));
    await expect(args.onBack).toHaveBeenCalledOnce();
  },
};

export const Providers: Story = {
  args: { page: 'providers' },
  beforeEach: () => {
    const { api } = mockThreads();
    mocked(api.listModels).mockResolvedValue({
      accounts: [{ ...models('Model A'), accountId: 'account-1', error: 'The key was refused.' }],
    });
  },
  play: async ({ args }) => {
    const claude = await screen.findByRole('region', { name: 'Anthropic / Claude' });
    await expect(await within(claude).findByText(/^5 hours: 42% used/)).toBeVisible();
    await expect(within(claude).getByText('Week: 12% used')).toBeVisible();
    await expect(await within(claude).findByText('The key was refused.')).toBeVisible();
    // The one in use has nothing to be switched to.
    await more(claude, 'Personal plan');
    await expect(screen.queryByRole('menuitem', { name: 'Use' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await choose(claude, 'Work key', 'Use');
    await waitFor(() =>
      expect(gateway.activateProvider).toHaveBeenCalledWith(args.gatewayUrl, 'account-2'),
    );
    const openai = screen.getByRole('region', { name: 'OpenAI / Codex' });
    await expect(within(openai).getByText(/Sign in again/)).toBeVisible();

    // Nothing is removed before it is asked.
    await choose(claude, 'Work key', 'Remove');
    const ask = await screen.findByRole('dialog');
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await expect(gateway.revokeProvider).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await choose(claude, 'Work key', 'Remove');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    );
    await expect(gateway.revokeProvider).toHaveBeenCalledWith(args.gatewayUrl, 'account-2');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
};

export const RenamesAnAccount: Story = {
  args: { page: 'providers' },
  play: async ({ args }) => {
    const claude = await screen.findByRole('region', { name: 'Anthropic / Claude' });
    await choose(claude, 'Work key', 'Rename');
    const field = await screen.findByRole('textbox', { name: 'Name' });
    await expect(field).toHaveValue('Work key');
    await userEvent.clear(field);
    await userEvent.type(field, 'Team{Enter}');
    await waitFor(() =>
      expect(gateway.renameProvider).toHaveBeenCalledWith(args.gatewayUrl, 'account-2', 'Team'),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
};

/** One nobody named goes by how it signs in: its provider is said above it. */
export const UnnamedAccounts: Story = {
  args: { page: 'providers' },
  beforeEach: () => {
    mocked(gateway.loadGatewaySetup).mockResolvedValue({
      agents: [],
      providers: [
        account({ label: 'anthropic', mode: 'api', active: false }),
        account({ id: 'account-2', label: 'anthropic' }),
      ],
    });
  },
  play: async () => {
    const claude = await screen.findByRole('region', { name: 'Anthropic / Claude' });
    await expect(within(claude).queryByText('anthropic')).toBeNull();
    await expect(within(claude).getByText('API key')).toBeVisible();
    await choose(claude, 'Subscription', 'Rename');
    await expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
};

/** Asked for where there is none, it is the first page. */
export const NoMachinesHere: Story = {
  args: { page: 'machines' },
  play: async () => {
    await expect(await screen.findByRole('heading', { name: 'General' })).toBeVisible();
    await expect(listMachines).not.toHaveBeenCalled();
  },
};

export const Machines: Story = {
  args: { mode: 'server', page: 'machines' },
  play: async () => {
    await expect(await screen.findByRole('heading', { name: 'Machines' })).toBeVisible();
    await expect(await screen.findByRole('button', { name: 'Connect a machine' })).toBeVisible();
  },
};

export const ConnectsAProvider: Story = {
  args: { page: 'providers' },
  play: async () => {
    const more = await screen.findByRole('region', { name: 'Connect a provider' });
    await expect(within(more).queryByRole('button', { name: /Anthropic/ })).toBeNull();
    await userEvent.click(within(more).getByRole('button', { name: /Gemini/ }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeVisible());
  },
};
