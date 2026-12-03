import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { StudioIsland, studioTabs } from './StudioIsland';

const meta = {
  title: 'Components/Bot/Studio Island',
  component: StudioIsland,
  args: {
    bot: {
      shape: 'orb',
      color: 'violet',
      eyes: 'wide',
      iris: 'black',
      hat: 'none',
      glasses: 'none',
    },
    value: 'shape',
    scrolled: false,
    onChange: fn(),
  },
  render: function Chosen(args) {
    const [value, setValue] = useState(args.value);
    return (
      <StudioIsland
        {...args}
        value={value}
        onChange={(tab) => {
          args.onChange(tab);
          setValue(tab);
        }}
      />
    );
  },
} satisfies Meta<typeof StudioIsland>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Only one is chosen, and it is the one that says its name. */
export const Chooses: Story = {
  play: async ({ args }) => {
    for (const { value, label } of studioTabs.slice(1)) {
      await userEvent.click(screen.getByRole('button', { name: label }));
      await expect(args.onChange).toHaveBeenLastCalledWith(value);
      await expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(1);
    }
  },
};

export const Scrolled: Story = { args: { scrolled: true } };

/** The eyes' colour is on their sign. */
export const ColoredEyes: Story = {
  args: {
    bot: {
      shape: 'cat',
      color: 'mint',
      eyes: 'cyclops',
      iris: 'blue',
      hat: 'none',
      glasses: 'none',
    },
    value: 'eyes',
  },
};
