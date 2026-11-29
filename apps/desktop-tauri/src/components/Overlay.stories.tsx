import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Button } from './Button';
import { Overlay, OverlayActions } from './Overlay';

const meta = {
  title: 'Components/Overlay',
  component: Overlay,
  args: {
    open: true,
    title: 'Connect a provider',
    onOpenChange: () => {},
    size: 'form',
    animation: 'stepper',
    children: null,
  },
} satisfies Meta<typeof Overlay>;

export default meta;

type Story = StoryObj<typeof meta>;

function InteractiveOverlay() {
  const [open, setOpen] = useState(true);

  return (
    <div className="grid min-h-80 place-items-center text-ink">
      {!open ? <Button onClick={() => setOpen(true)}>Open overlay</Button> : null}
      <Overlay
        open={open}
        onOpenChange={setOpen}
        title="Connect a provider"
        size="form"
        animation="stepper"
      >
        <form
          id="overlay-demo-form"
          className="grid gap-4 p-7"
          onSubmit={(event) => event.preventDefault()}
        >
          <header className="grid gap-1.5 pr-10">
            <h2 className="text-lg font-semibold tracking-tight">Connect a provider</h2>
            <p className="text-sm text-muted">
              Actions remain anchored while the form content scrolls.
            </p>
          </header>
          <label className="grid gap-1.5 text-sm">
            Account name
            <input className="h-10 rounded-xl border border-glass-edge bg-glass px-3" />
          </label>
          <OverlayActions>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Save
            </Button>
          </OverlayActions>
        </form>
      </Overlay>
    </div>
  );
}

export const FormOverlay: Story = {
  render: () => <InteractiveOverlay />,
};
