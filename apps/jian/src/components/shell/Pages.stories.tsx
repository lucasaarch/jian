import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor } from 'storybook/test';
import { Page } from '../Page';
import { Pages, type Place } from './Pages';

const places: Place[] = [
  { view: 'Chat' },
  { view: 'Artifacts' },
  { view: 'Landing page' },
  { view: 'Settings' },
];

const meta = {
  title: 'Components/Shell/Pages',
  component: Pages,
  parameters: { layout: 'fullscreen' },
  args: { place: { view: 'Chat' }, children: null },
  render: function Going() {
    const [at, setAt] = useState<Place>({ view: 'Chat' });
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

/** Changing places shows only the page the person chose. */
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
