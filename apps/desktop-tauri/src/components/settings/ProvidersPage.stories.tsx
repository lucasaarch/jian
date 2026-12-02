import type { ProviderAccountSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen } from 'storybook/test';
import * as gateway from '../../platform/gatewayApi';
import { mockThreads } from '../../storybook/threads';
import { ProvidersPage } from './ProvidersPage';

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

let gateways = 0;

const meta = {
  title: 'Components/Settings/Providers Page',
  component: ProvidersPage,
  args: { gatewayUrl: '' },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="flex h-dvh flex-col bg-canvas text-ink">
        <Story />
      </div>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://providers-${gateways}.test`;
    mockThreads();
    mocked(gateway.loadGatewaySetup).mockResolvedValue({ agents: [], providers: [] });
  },
} satisfies Meta<typeof ProvidersPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** With no account yet, there is only what may be connected. */
export const NoneYet: Story = {};

/**
 * Two of one vendor, of which one is in use. One nobody named is called by how it signs in, which
 * is then said once. Only one whose sign-in ended says so.
 */
export const Accounts: Story = {
  beforeEach: () => {
    mocked(gateway.loadGatewaySetup).mockResolvedValue({
      agents: [],
      providers: [
        account({ mode: 'api', label: 'Work key' }),
        account({ id: 'account-2', mode: 'api', label: 'Home key', active: false }),
        account({ id: 'account-3', label: 'anthropic', active: false }),
        account({ id: 'account-4', provider: 'openai', needsLogin: true, active: false }),
        account({ id: 'account-5', provider: 'openai', label: 'Work', active: false }),
      ],
    });
  },
  play: async () => {
    await expect(await screen.findByText('Work key')).toBeInTheDocument();
    await expect(screen.getByText('Home key')).toBeInTheDocument();
    await expect(screen.getAllByText('In use')).toHaveLength(1);
    await expect(screen.getAllByText('API key')).toHaveLength(2);
    // The two named subscriptions say it in a badge, and the unnamed one only as its name.
    await expect(screen.getAllByText('Subscription')).toHaveLength(3);
    await expect(screen.getAllByText('Sign in again')).toHaveLength(1);
  },
};

export const LongName: Story = {
  beforeEach: () => {
    mocked(gateway.loadGatewaySetup).mockResolvedValue({
      agents: [],
      providers: [account({ label: 'An account with a name that goes on '.repeat(3) })],
    });
  },
};
