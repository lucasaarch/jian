import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { SignedOut } from './SignedOut';

const meta = {
  title: 'Components/Welcome/Signed Out',
  component: SignedOut,
  args: { onUseOwnServer: fn(async () => ({})) },
} satisfies Meta<typeof SignedOut>;

export default meta;

type Story = StoryObj<typeof meta>;

export const WelcomeSignedOut: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Use your own server' })).toBeVisible();
  },
};

export const WelcomeOwnServerForm: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Use your own server' }));
    await userEvent.type(canvas.getByLabelText('Server address'), 'http://127.0.0.1:4410');
    await userEvent.type(canvas.getByLabelText('Token'), 'synthetic-owner-token');
    await expect(canvas.getByLabelText('Token')).toHaveAttribute('type', 'password');
    await userEvent.click(canvas.getByRole('button', { name: 'Connect' }));
    await expect(args.onUseOwnServer).toHaveBeenCalledWith(
      'http://127.0.0.1:4410',
      'synthetic-owner-token',
    );
  },
};

export const WelcomeOwnServerRefused: Story = {
  args: {
    onUseOwnServer: fn(async () => {
      throw new Error('A server on the internet needs https, so your token is not sent in clear.');
    }),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Use your own server' }));
    await userEvent.type(canvas.getByLabelText('Server address'), 'http://jian.example.test');
    await userEvent.type(canvas.getByLabelText('Token'), 'synthetic-owner-token');
    await userEvent.click(canvas.getByRole('button', { name: 'Connect' }));
    await expect(await canvas.findByRole('alert')).toHaveTextContent('needs https');
  },
};
