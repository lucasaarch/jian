import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test';
import type { ConnectGatewayInput, GatewayConnection } from '../../../shared/desktop';
import { GatewayConnectionDialog } from './GatewayConnectionDialog';

const connection = {
  id: 'studio',
  kind: 'remote',
  name: 'Studio',
  url: 'https://gateway.example.com',
} satisfies GatewayConnection;

const meta = {
  title: 'Components/Machines/Gateway connection',
  component: GatewayConnectionDialog,
  args: {
    onConnect: fn(async ({ token }: ConnectGatewayInput) => {
      if (token !== 'synthetic-valid-token') {
        throw new Error(
          "Error invoking remote method 'gateway:connect': Error: The gateway refused the token.",
        );
      }
      return connection;
    }),
    onDisconnect: fn(async () => {}),
    onClose: fn(),
  },
} satisfies Meta<typeof GatewayConnectionDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Connect: Story = {
  play: async ({ args }) => {
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Connect a self-hosted gateway' }),
    );
    await userEvent.type(dialog.getByLabelText('Gateway URL'), connection.url);
    const token = dialog.getByLabelText('Gateway token');
    await userEvent.type(token, 'synthetic-invalid-token');
    await userEvent.click(dialog.getByRole('button', { name: 'Connect' }));
    await expect(await dialog.findByRole('alert')).toHaveTextContent(
      'The gateway refused the token.',
    );
    await expect(dialog.getByLabelText('Gateway URL')).toHaveValue(connection.url);

    await userEvent.clear(token);
    await userEvent.type(token, 'synthetic-valid-token');
    await userEvent.click(dialog.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(args.onClose).toHaveBeenCalled());
  },
};

export const Disconnect: Story = {
  args: { connection },
  play: async ({ args }) => {
    const dialog = within(await screen.findByRole('dialog', { name: 'Disconnect Studio?' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(args.onClose).toHaveBeenCalled());
    await expect(args.onDisconnect).toHaveBeenCalledWith(connection.id);
  },
};
