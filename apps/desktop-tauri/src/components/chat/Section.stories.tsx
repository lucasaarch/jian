import type { Meta, StoryObj } from '@storybook/react-vite';
import { Nothing, quiet, Section } from './Section';

const meta = {
  title: 'Components/Chat/Section',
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

export const Nothings: Story = {};

export const WithAnAction: Story = {
  args: {
    action: (
      <button type="button" className={quiet}>
        Add
      </button>
    ),
  },
};
