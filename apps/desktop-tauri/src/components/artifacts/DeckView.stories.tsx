import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent } from 'storybook/test';
import { FRAMES } from '../../storybook/artifacts';
import { DeckView } from './DeckView';

const meta = {
  title: 'Components/Artifacts/Deck View',
  component: DeckView,
  args: {
    gatewayUrl: FRAMES,
    title: 'Pitch',
    slides: ['#f3e9d2', '#d2e9f3', '#e3f3d2'].map(
      (color, at) =>
        `<div style="height:100%;display:grid;place-items:center;background:${color};font-size:120px">Slide ${at + 1}</div>`,
    ),
  },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="h-dvh bg-canvas text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DeckView>;

export default meta;
type Story = StoryObj<typeof meta>;

const at = (text: string) => expect(screen.getByRole('status')).toHaveTextContent(text);

/** By the buttons or the arrows, and never past either end. */
export const Turns: Story = {
  play: async () => {
    const button = (name: string) => screen.getByRole('button', { name });
    await at('1 of 3');
    await expect(button('Previous slide')).toBeDisabled();
    await userEvent.click(button('Next slide'));
    await at('2 of 3');
    // The keys go on from where the button was pressed.
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    await at('3 of 3');
    await expect(button('Next slide')).toBeDisabled();
    await userEvent.keyboard('{ArrowLeft}');
    await at('2 of 3');
  },
};

export const OneSlide: Story = {
  args: { slides: ['<h1>Only this one</h1>'] },
  play: async () => {
    await at('1 of 1');
    await expect(screen.getByRole('button', { name: 'Next slide' })).toBeDisabled();
  },
};
