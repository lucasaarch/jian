import type { Meta, StoryObj } from '@storybook/react-vite';
import { SendButton } from './SendButton';

const meta = {
  title: 'Components/Chat/Send Button',
  component: SendButton,
  args: { agentName: 'Mira', stops: false, disabled: false },
  decorators: [
    (Story) => (
      <form onSubmit={(event) => event.preventDefault()}>
        <Story />
      </form>
    ),
  ],
} satisfies Meta<typeof SendButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Stops: Story = { args: { stops: true } };

export const NothingToSend: Story = { args: { disabled: true } };
