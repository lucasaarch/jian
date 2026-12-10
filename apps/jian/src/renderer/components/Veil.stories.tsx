import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { Veil } from './Veil';

const meta = {
  title: 'Components/Veil',
  component: Veil,
  args: { edge: 'bottom' },
  parameters: { layout: 'fullscreen' },
  render: () => (
    <div className="relative h-dvh bg-canvas text-ink">
      <section
        aria-label="Sample conversation"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The text scroller needs a keyboard focus target.
        tabIndex={0}
        className="h-full overflow-y-auto px-8 py-4 text-[15px] leading-relaxed"
      >
        {Array.from({ length: 60 }, (_, at) => `${at + 1}. What was said goes by under it.`).map(
          (line) => (
            <p key={line}>{line}</p>
          ),
        )}
      </section>
      <Veil edge="top" className="top-0 h-20" />
      <Veil edge="bottom" className="bottom-0 h-56" />
    </div>
  ),
} satisfies Meta<typeof Veil>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BothEnds: Story = {
  play: async ({ canvasElement }) => {
    // What is under it is still what is pressed and scrolled.
    const { width, height } = canvasElement.getBoundingClientRect();
    for (const y of [20, height - 20])
      await expect(document.elementFromPoint(width / 2, y)?.closest('[aria-hidden]')).toBeNull();
  },
};
