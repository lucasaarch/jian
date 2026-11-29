import type { Meta, StoryObj } from '@storybook/react-vite';
import { IntroStep } from './IntroStep';

const meta = {
  title: 'Components/Welcome/Intro Step',
  component: IntroStep,
} satisfies Meta<typeof IntroStep>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
