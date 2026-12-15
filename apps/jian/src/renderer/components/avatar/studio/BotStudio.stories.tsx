import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { encodeBot } from '../../../lib/bot/descriptor';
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

async function clickOption(name: string) {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
}

export const DressUp: Story = {
  play: async ({ args }) => {
    await clickOption('Kitty');
    await clickOption('Hat');
    await clickOption('Wizard');
    await clickOption('Done');
    await expect(args.onDone).toHaveBeenCalledWith(
      encodeBot({ ...args.bot, shape: 'cat', hat: 'wizard' }),
    );
  },
};

export const EyeColor: Story = {
  play: async ({ args }) => {
    await clickOption('Eyes');
    await clickOption('Pills');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Blue eyes' })).toBeNull());
    await clickOption('Cyclops');
    await clickOption('Blue eyes');
    await clickOption('Done');
    await expect(args.onDone).toHaveBeenCalledWith(
      encodeBot({ ...args.bot, eyes: 'cyclops', iris: 'blue' }),
    );
  },
};

export const CancelKeepsTheBot: Story = {
  play: async ({ args }) => {
    await clickOption('Ghost');
    await clickOption('Cancel');
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
    await expect(args.onDone).not.toHaveBeenCalled();
  },
};
