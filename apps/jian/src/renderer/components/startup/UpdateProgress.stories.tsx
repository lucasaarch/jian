import type { Meta, StoryObj } from '@storybook/react-vite';
import { UpdateProgress } from './UpdateProgress';

const meta = {
  title: 'Components/Update Progress',
  component: UpdateProgress,
} satisfies Meta<typeof UpdateProgress>;

export default meta;

export const Downloading: StoryObj<typeof meta> = {
  args: { label: 'Version 2.1.0', percent: 42 },
};
