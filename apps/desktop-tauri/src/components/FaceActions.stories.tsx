import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { FaceActions } from './FaceActions';

const meta = {
  title: 'Components/Face Actions',
  component: FaceActions,
  args: {
    agent: {
      name: 'Mira',
      avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
    },
    onChange: fn(),
  },
} satisfies Meta<typeof FaceActions>;

export default meta;
type Story = StoryObj<typeof meta>;

/** It is changed in the studio, and only once it is done there. */
export const Customizes: Story = {
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Hat' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Wizard' }));
    await expect(args.onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await expect(args.onChange).toHaveBeenCalledWith(expect.stringContaining('hat=wizard'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
};

export const Disabled: Story = {
  args: { disabled: true },
  play: async () => {
    await expect(screen.getByRole('button', { name: 'Customize' })).toBeDisabled();
  },
};
