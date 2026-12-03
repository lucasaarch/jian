import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { BotStudio } from './BotStudio';

const meta = {
  title: 'Components/Bot/Studio',
  component: BotStudio,
  args: {
    open: true,
    bot: {
      shape: 'orb',
      color: 'violet',
      eyes: 'wide',
      iris: 'black',
      hat: 'none',
      glasses: 'none',
    },
    onOpenChange: fn(),
    onDone: fn(),
  },
} satisfies Meta<typeof BotStudio>;

export default meta;

type Story = StoryObj<typeof meta>;

export const DressUp: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Kitty' }));
    await userEvent.click(screen.getByRole('button', { name: 'Hat' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Wizard' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await expect(args.onDone).toHaveBeenCalledWith({ ...args.bot, shape: 'cat', hat: 'wizard' });
  },
};

export const EyeColor: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Eyes' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Pills' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Blue eyes' })).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Cyclops' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Blue eyes' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await expect(args.onDone).toHaveBeenCalledWith({ ...args.bot, eyes: 'cyclops', iris: 'blue' });
  },
};

export const CancelKeepsTheBot: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Ghost' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
    await expect(args.onDone).not.toHaveBeenCalled();
  },
};
