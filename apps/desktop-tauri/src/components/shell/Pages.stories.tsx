import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor } from 'storybook/test';
import { Page } from '../Page';
import { Pages, type Place, wayOf } from './Pages';

const places: Place[] = [
  { view: 'Chat', depth: 1, order: 0 },
  { view: 'Artifacts', depth: 1, order: 5 },
  { view: 'Landing page', depth: 2, order: 5 },
  { view: 'Settings', depth: 2, order: 9 },
];

const meta = {
  title: 'Components/Shell/Pages',
  component: Pages,
  parameters: { layout: 'fullscreen' },
  args: { place: { view: 'Chat', depth: 1, order: 0 }, children: null },
  render: function Going() {
    const [at, setAt] = useState<Place>({ view: 'Chat', depth: 1, order: 0 });
    return (
      <div className="flex h-dvh flex-col bg-canvas text-ink">
        <nav className="flex gap-2 p-4 text-sm">
          {places.map((place) => (
            <button key={place.view} type="button" onClick={() => setAt(place)}>
              {place.view}
            </button>
          ))}
        </nav>
        <Pages place={at}>
          <Page title={`In ${at.view}`} />
        </Pages>
      </div>
    );
  },
} satisfies Meta<typeof Pages>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The one that leaves is still seen a moment, and is not used any more. */
export const FromOneToAnother: Story = {
  play: async ({ canvas }) => {
    for (const { view } of [...places.slice(1), ...places].reverse()) {
      await userEvent.click(canvas.getByRole('button', { name: view }));
      await waitFor(() => expect(canvas.getAllByRole('heading')).toHaveLength(1));
      await expect(canvas.getByRole('heading')).toHaveTextContent(`In ${view}`);
      await waitFor(() => expect(canvas.getByRole('heading')).toBeVisible());
    }
  },
};

export const Ways: Story = {
  play: async () => {
    const [chat, artifacts, page] = places as [Place, Place, Place];
    await expect(wayOf(artifacts, page).x).toBeGreaterThan(0);
    await expect(wayOf(page, artifacts).x).toBeLessThan(0);
    await expect(wayOf(chat, artifacts)).toEqual({ x: 0, y: 16 });
    await expect(wayOf(artifacts, chat)).toEqual({ x: 0, y: -16 });
  },
};
