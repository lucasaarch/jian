import type {
  CodexDeviceLoginStarted,
  CreateProviderRequest,
  ProviderAccountSummary,
  StartCodexDeviceLogin,
} from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
import { fn, mocked } from 'storybook/test';
import { readCodexDeviceLoginStatus } from '../../platform/gatewayApi';
import { Button } from '../Button';
import { ProviderConnectDialog } from './ProviderConnectDialog';
import { providerChoices } from './providerCatalog';

const connectedAccount: ProviderAccountSummary = {
  id: 'provider-synthetic-openai',
  provider: 'openai',
  mode: 'api',
  label: 'Synthetic account',
  baseUrl: null,
  active: true,
  hasKey: true,
  needsLogin: false,
  createdAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/Agent Creation/Provider Connect Dialog',
  component: ProviderConnectDialog,
  beforeEach: () => {
    mocked(readCodexDeviceLoginStatus).mockResolvedValue({
      status: 'pending',
      account: null,
      error: null,
    });
  },
  args: {
    open: true,
    provider: providerChoices[1],
    anotherAccount: false,
    gatewayUrl: 'http://127.0.0.1:4410',
    onOpenChange: fn(),
    onSaveProvider: fn(async (_request: CreateProviderRequest) => connectedAccount),
    onStartCodexDeviceLogin: fn(
      async (_request: StartCodexDeviceLogin): Promise<CodexDeviceLoginStarted> => ({
        loginId: 'synthetic-login',
        verificationUrl: 'https://auth.openai.com/codex/device',
        userCode: 'ABCD-EFGH',
      }),
    ),
    onOpenAuthorizationUrl: fn(async (_url: string) => {}),
    onProviderActivated: fn((_provider: ProviderAccountSummary) => {}),
  },
  render: (args) => <InteractiveProviderDialog {...args} />,
} satisfies Meta<typeof ProviderConnectDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

function InteractiveProviderDialog(args: ComponentProps<typeof ProviderConnectDialog>) {
  const [open, setOpen] = useState(args.open);

  return (
    <div className="grid min-h-64 place-items-center">
      {!open ? <Button onClick={() => setOpen(true)}>Connect provider</Button> : null}
      <ProviderConnectDialog
        {...args}
        open={open}
        onOpenChange={(nextOpen) => {
          args.onOpenChange(nextOpen);
          setOpen(nextOpen);
        }}
      />
    </div>
  );
}

export const OpenAi: Story = {};

export const ChatGptSignIn: Story = {};

export const ChatGptSignInFailed: Story = {
  beforeEach: () => {
    mocked(readCodexDeviceLoginStatus).mockResolvedValue({
      status: 'failed',
      account: null,
      error: 'The login was not completed. Try again.',
    });
  },
};

export const AnthropicCredentials: Story = {
  args: {
    provider: providerChoices[0],
  },
};

export const LocalOllama: Story = {
  args: {
    provider: providerChoices[6],
  },
};
