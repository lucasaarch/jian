import type { Meta, StoryObj } from '@storybook/react-vite';
import { createPortal } from 'react-dom';
import { expect, screen } from 'storybook/test';
import { ShellColumn } from './ShellColumn';
import { type ColumnName, useColumnSlots } from './shellContext';

/** A column, with something in each place of its toolbar. */
function Column({ name }: { name: ColumnName }) {
  const slots = useColumnSlots();
  return (
    <div className="relative flex h-dvh flex-col bg-canvas text-ink">
      <ShellColumn
        name={name}
        slots={slots}
        insetStart={12}
        insetEnd={12}
        transition={{ duration: 0 }}
      >
        <section
          aria-label="Scrollable content"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: The text scroller needs a keyboard focus target.
          tabIndex={0}
          className="under-toolbar min-h-0 flex-1 overflow-y-auto px-6"
        >
          {Array.from({ length: 40 }, (_, at) => `Line ${at + 1} of what scrolls under it.`).map(
            (line) => (
              <p key={line} className="py-1 text-sm">
                {line}
              </p>
            ),
          )}
        </section>
      </ShellColumn>
      {slots.start ? createPortal(<button type="button">Start</button>, slots.start) : null}
      {slots.principal ? createPortal(<span>Principal</span>, slots.principal) : null}
      {slots.end ? createPortal(<span>End</span>, slots.end) : null}
    </div>
  );
}

const meta = {
  title: 'Components/Shell/Column',
  component: Column,
  parameters: { layout: 'fullscreen' },
  args: { name: 'content' },
} satisfies Meta<typeof Column>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each where it is, and the window moves by all that is empty between them. */
export const Content: Story = {
  play: async ({ canvasElement }) => {
    const left = async (text: string) =>
      (await screen.findByText(text)).getBoundingClientRect().left;
    await expect(await left('Start')).toBeLessThan(await left('Principal'));
    await expect(await left('Principal')).toBeLessThan(await left('End'));
    const toolbar = canvasElement.querySelector('[data-toolbar=content]');
    if (!toolbar) throw new Error('Content toolbar did not render');
    await expect(getComputedStyle(toolbar).getPropertyValue('app-region')).toBe('drag');
    const button = screen.getByRole('button', { name: 'Start' });
    await expect(getComputedStyle(button).getPropertyValue('app-region')).toBe('no-drag');
  },
};

export const Sidebar: Story = { args: { name: 'sidebar' } };
