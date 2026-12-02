import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, within } from 'storybook/test';
import { McpLoginDialog } from './McpLoginDialog';

const meta = {
  title: 'Components/Settings/Mcp Login Dialog',
  component: McpLoginDialog,
  parameters: { layout: 'fullscreen' },
  args: { open: true, name: 'Docs', busy: false, onFinish: fn(), onOpenChange: fn() },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <McpLoginDialog {...args} />
    </div>
  ),
} satisfies Meta<typeof McpLoginDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Pastes: Story = {
  play: async ({ args }) => {
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Address' }),
      'http://127.0.0.1:1/jian/mcp?code=abc&state=xyz',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await expect(args.onFinish).toHaveBeenCalledWith({ code: 'abc', state: 'xyz' });
  },
};

/** An address with no code is not sent. */
export const NoCode: Story = {
  play: async ({ args }) => {
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Address' }),
      'http://127.0.0.1:1/jian/mcp?error=denied',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await expect(await within(dialog).findByText(/has no code/)).toBeVisible();
    await expect(args.onFinish).not.toHaveBeenCalled();
  },
};
