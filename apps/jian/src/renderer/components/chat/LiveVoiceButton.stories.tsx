import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor, within } from 'storybook/test';
import { LiveVoiceButton } from './LiveVoiceButton';

const meta = {
  title: 'Components/Live voice button',
  component: LiveVoiceButton,
  args: {
    active: false,
    disabled: false,
    accounts: [
      { id: 'personal', label: 'OpenAI', detail: 'Personal', start: fn() },
      { id: 'studio', label: 'OpenAI', detail: 'Studio', start: fn() },
    ],
    unavailableText: 'No accounts available',
    onShowControls: fn(),
  },
} satisfies Meta<typeof LiveVoiceButton>;

export default meta;

export const ChooseAccount: StoryObj<typeof meta> = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Start live voice' }));
    const menu = await screen.findByRole('menu');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Studio/ }));
    await expect(args.accounts[1]?.start).toHaveBeenCalled();
    await expect(args.accounts[0]?.start).not.toHaveBeenCalled();
    await waitFor(() => expect(menu).not.toBeInTheDocument());
  },
};
