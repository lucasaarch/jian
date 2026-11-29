import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, mocked } from 'storybook/test';
import App from './App';
import { useGatewayConnection } from './hooks/useGatewayConnection';
import { mockWeb } from './storybook/tauri';

const meta = {
  title: 'Jian/Desktop App',
  component: App,
  parameters: {
    layout: 'fullscreen',
  },
} satisfies Meta<typeof App>;

export default meta;

type Story = StoryObj<typeof meta>;

export const StartingWeb: Story = {
  beforeEach: () => {
    mockWeb();
    mocked(useGatewayConnection).mockReturnValue({
      state: 'connecting',
      retry: fn(),
      gatewayUrl: 'http://example.test',
      mode: 'server',
    });
  },
};
