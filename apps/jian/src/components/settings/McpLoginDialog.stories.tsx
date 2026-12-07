import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, within } from 'storybook/test';
import { McpLoginDialog } from './McpLoginDialog';

const meta = {
  title: 'Components/Settings/Mcp Login Dialog',
  component: McpLoginDialog,
  parameters: { layout: 'fullscreen' },
  args: { open: true, name: 'Docs', failure: null, onOpenChange: fn() },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <McpLoginDialog {...args} />
    </div>
  ),
} satisfies Meta<typeof McpLoginDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The person is in the browser: nothing to type, only to wait or give up. */
export const Waiting: Story = {
  play: async ({ args }) => {
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to Docs' });
    await expect(within(dialog).getByRole('status')).toHaveTextContent(
      'Waiting for you to finish in the browser…',
    );
    await expect(within(dialog).queryByRole('textbox')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

/** It ended without an account: why, in the gateway's words. */
export const Failed: Story = {
  args: { failure: 'The sign-in was declined or did not finish at the service.' },
  play: async ({ args }) => {
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to Docs' });
    await expect(within(dialog).getByRole('alert')).toHaveTextContent(/declined/);
    await expect(within(dialog).queryByRole('status')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};
