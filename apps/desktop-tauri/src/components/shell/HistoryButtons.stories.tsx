import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, screen, userEvent } from 'storybook/test';
import { mac } from '../../lib/platform';
import { HistoryButtons } from './HistoryButtons';

const meta = {
  title: 'Components/Shell/History Buttons',
  component: HistoryButtons,
  args: { navigation: { back: fn(), forward: fn(), canBack: true, canForward: true } },
  decorators: [
    (Story) => (
      <div className="flex text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof HistoryButtons>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Both: Story = {
  play: async ({ args: { navigation } }) => {
    await userEvent.click(screen.getByRole('button', { name: /^Back/ }));
    await expect(navigation.back).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: /^Forward/ }));
    await expect(navigation.forward).toHaveBeenCalledOnce();
  },
};

/** By the keys each system has for it, and by none without them. */
export const ByKeys: Story = {
  play: async ({ args: { navigation } }) => {
    const key = mac ? '[' : 'ArrowLeft';
    await fireEvent.keyDown(document.body, { key });
    await expect(navigation.back).not.toHaveBeenCalled();
    await fireEvent.keyDown(document.body, { key, metaKey: mac, altKey: !mac });
    await expect(navigation.back).toHaveBeenCalledOnce();
  },
};

export const AtTheStart: Story = {
  args: { navigation: { back: fn(), forward: fn(), canBack: false, canForward: false } },
  play: async () => {
    for (const button of screen.getAllByRole('button')) await expect(button).toBeDisabled();
  },
};
