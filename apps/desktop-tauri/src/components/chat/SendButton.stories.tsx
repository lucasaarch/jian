import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { SendButton } from './SendButton';

const onSubmit = fn();

const meta = {
  title: 'Components/Chat/Send Button',
  component: SendButton,
  args: { agentName: 'Mira', stops: false, disabled: false },
  decorators: [
    (Story) => (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <Story />
      </form>
    ),
  ],
  beforeEach: () => {
    onSubmit.mockClear();
  },
} satisfies Meta<typeof SendButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Sends: Story = {
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await expect(onSubmit).toHaveBeenCalledOnce();
  },
};

export const Stops: Story = {
  args: { stops: true },
  play: async () => {
    await expect(screen.getByRole('button', { name: 'Stop Mira' })).toBeEnabled();
  },
};

export const NothingToSend: Story = {
  args: { disabled: true },
  play: async () => {
    await expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  },
};
