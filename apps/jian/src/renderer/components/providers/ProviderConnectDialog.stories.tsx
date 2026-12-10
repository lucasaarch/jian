import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent, within } from 'storybook/test';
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
