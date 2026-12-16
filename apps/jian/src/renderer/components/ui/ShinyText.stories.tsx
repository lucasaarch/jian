import type { Meta, StoryObj } from '@storybook/react-vite';
import { ShinyText } from './ShinyText';

const meta = {
  title: 'Components/Shiny Text',
  component: ShinyText,
  tags: ['!test'],
  args: {
    text: 'Preparing your workspace',
    color: 'var(--muted)',
    shineColor: 'var(--ink)',
  },
} satisfies Meta<typeof ShinyText>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Loop: Story = {};

export const BackAndForth: Story = {
  args: { speed: 0.4, delay: 0.5, yoyo: true },
};

export const OnHover: Story = {
  args: { text: 'Hover to preview', trigger: 'hover' },
};

export const InView: Story = {
  args: { text: 'Shines once when visible', trigger: 'view' },
};

export const Disabled: Story = {
  args: { disabled: true },
};
