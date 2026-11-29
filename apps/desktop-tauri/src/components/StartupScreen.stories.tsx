import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { StartupScreen } from './StartupScreen';

const meta = {
  title: 'Components/Startup Screen',
  component: StartupScreen,
  parameters: {
    layout: 'fullscreen',
  },
  args: {
    onRetry: fn(),
  },
} satisfies Meta<typeof StartupScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Connecting: Story = {
  args: {
    gatewayState: 'connecting',
  },
};

export const Connected: Story = {
  args: {
    gatewayState: 'connected',
  },
};

export const GatewayUnavailable: Story = {
  args: {
    gatewayState: 'unavailable',
  },
};
