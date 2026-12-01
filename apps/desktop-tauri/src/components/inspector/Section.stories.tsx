import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { Nothing, quiet, Section } from './Section';

const onAdd = fn();

const meta = {
  title: 'Components/Inspector/Section',
  component: Section,
  args: { title: 'Schedules', children: <Nothing>Nothing is scheduled.</Nothing> },
  decorators: [
    (Story) => (
      <div className="w-72 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Section>;

export default meta;
type Story = StoryObj<typeof meta>;

/** It is found by its name. */
export const Nothings: Story = {
  play: async () => {
    const section = screen.getByRole('region', { name: 'Schedules' });
    await expect(section).toHaveTextContent('Nothing is scheduled.');
  },
};

export const WithAnAction: Story = {
  args: {
    action: (
      <button type="button" className={quiet} onClick={onAdd}>
        Add
      </button>
    ),
  },
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await expect(onAdd).toHaveBeenCalled();
  },
};
