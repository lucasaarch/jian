import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test';
import { providerChoices } from '../../lib/providers/catalog';
import { Button } from '../ui/Button';
import { ProviderConnectDialog } from './ProviderConnectDialog';

const [anthropic, openai] = providerChoices;

const meta = {
  title: 'Components/Agent Creation/Provider Connect Dialog',
  component: ProviderConnectDialog,
  args: {
    gatewayId: 'story',
    anotherAccount: false,
    provider: openai,
    open: true,
    onOpenChange: fn(),
  },
  render: function InteractiveDialog(args) {
    const [open, setOpen] = useState(true);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Connect provider</Button>
        <ProviderConnectDialog {...args} open={open} onOpenChange={setOpen} />
      </>
    );
  },
} satisfies Meta<typeof ProviderConnectDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChatGptSignIn: Story = {
  play: async () => {
    const dialog = within(await screen.findByRole('dialog', { name: 'Connect OpenAI / Codex' }));
    const key = dialog.getByLabelText('OpenAI API key');
    await userEvent.type(key, 'synthetic-key');
    await userEvent.click(dialog.getByRole('button', { name: 'ChatGPT account' }));
    await expect(dialog.getByRole('button', { name: 'Continue with ChatGPT' })).toBeEnabled();
    await expect(dialog.queryByLabelText('OpenAI API key')).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'API key' }));
    await expect(dialog.getByLabelText('OpenAI API key')).toHaveValue('');
    await expect(dialog.getByRole('button', { name: /^Connect$/ })).toBeDisabled();
  },
};

export const ClaudePlan: Story = {
  args: { provider: anthropic },
  play: async () => {
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Connect Anthropic / Claude' }),
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Claude plan' }));
    await expect(dialog.getByLabelText('Claude setup token')).toBeRequired();
  },
};

const openVerification = fn(async (_url: string) => {});

export const ReconnectChatGpt: Story = {
  args: {
    account: {
      id: 'fixture-chatgpt',
      provider: 'openai',
      mode: 'subscription',
      credentialKind: 'subscription-token',
      label: 'Personal ChatGPT',
      baseUrl: null,
      active: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  },
  beforeEach: () => {
    const fetch = window.fetch;
    const bridge = window.jian;
    openVerification.mockClear();
    window.jian = { ...bridge, openLink: openVerification };
    const prefix = '/gateways/story/v1/providers/openai/device-login';
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === prefix && request.method === 'POST') {
        expect(await request.json()).toEqual({ accountId: 'fixture-chatgpt' });
        return Response.json({
          loginId: 'fixture-renewal',
          verificationUrl: 'https://auth.openai.com/codex/device',
          userCode: 'ABCD-1234',
        });
      }
      if (path === `${prefix}/fixture-renewal`) return Response.json({ status: 'pending' });
      return fetch(input, init);
    };
    return () => {
      window.fetch = fetch;
      window.jian = bridge;
    };
  },
  play: async () => {
    const popup = await screen.findByRole('dialog', { name: 'Reconnect Personal ChatGPT' });
    const dialog = within(popup);
    await expect(dialog.queryByLabelText('OpenAI API key')).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Continue with ChatGPT' }));
    await waitFor(() => expect(popup).toHaveStyle({ opacity: '1' }));
    await expect(await dialog.findByDisplayValue('ABCD-1234')).toBeVisible();
    await expect(openVerification).toHaveBeenCalledWith('https://auth.openai.com/codex/device');
  },
};

export const AnimatedExit: Story = {
  play: async () => {
    const popup = await screen.findByRole('dialog', { name: 'Connect OpenAI / Codex' });
    const key = within(popup).getByLabelText('OpenAI API key');
    await waitFor(() => expect(popup).toHaveStyle({ opacity: '1' }));
    await userEvent.keyboard('{Escape}');
    await expect(popup).toHaveAttribute('data-ending-style');
    await expect(key).toBeInTheDocument();
    await waitFor(() => expect(popup).not.toBeInTheDocument());
  },
};
