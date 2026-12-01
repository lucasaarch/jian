import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent } from 'storybook/test';
import { mockThreads } from '../../storybook/threads';
import { NewAgent } from './NewAgent';

const account = {
  id: 'account-1',
  provider: 'anthropic',
  mode: 'subscription',
  label: 'Personal plan',
  baseUrl: null,
  active: true,
  hasKey: true,
  needsLogin: false,
  createdAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/Agent Creation/New Agent',
  component: NewAgent,
  args: {
    gatewayUrl: 'http://new-agent.test',
    mode: 'local',
    providers: [account],
    onSaveProvider: fn(async () => account),
    onActivateProvider: fn(async () => account),
    onStartCodexDeviceLogin: fn(() => Promise.reject(new Error('not in this story'))),
    onOpenAuthorizationUrl: fn(async () => {}),
    onCreateAgent: fn(() => Promise.reject(new Error('That name is taken.'))),
    onListChannels: fn(async () => []),
    onCreateChannel: fn(() => Promise.reject(new Error('not in this story'))),
    onPairChannel: fn(() => Promise.reject(new Error('not in this story'))),
    onReadChannel: fn(() => Promise.reject(new Error('not in this story'))),
    onComplete: fn(),
    onCancel: fn(),
  },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="grid min-h-dvh place-items-center bg-canvas px-5 py-12 text-ink md:px-12">
        <Story />
      </div>
    ),
  ],
  beforeEach: () => {
    mockThreads();
  },
} satisfies Meta<typeof NewAgent>;

export default meta;
type Story = StoryObj<typeof meta>;

/** With a provider already there, it begins with who it is. */
export const BeginsWithWhoItIs: Story = {
  play: async () => {
    await expect(await screen.findByRole('textbox', { name: /name/i })).toBeInTheDocument();
  },
};

export const LeftWithEscape: Story = {
  play: async ({ args }) => {
    await screen.findByRole('textbox', { name: /name/i });
    await userEvent.keyboard('{Escape}');
    await expect(args.onCancel).toHaveBeenCalledOnce();
    await expect(mocked(args.onCreateAgent)).not.toHaveBeenCalled();
  },
};

/** With none, who answers is asked first. */
export const NoProviderYet: Story = {
  args: { providers: [] },
  play: async () => {
    await expect(await screen.findByText(/Anthropic/)).toBeInTheDocument();
  },
};
