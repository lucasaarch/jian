import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
import { fn } from 'storybook/test';
import { Button } from './Button';
import { Dialog } from './Dialog';

const meta = {
  title: 'Components/Dialog',
  component: Dialog,
  args: {
    open: true,
    onOpenChange: fn(),
    title: 'Connect a provider',
    children: (
      <div className="grid gap-5 p-7">
        <header className="grid gap-1.5 pr-10">
          <h2 className="text-lg font-semibold tracking-tight">Connect a provider</h2>
          <p className="text-sm text-muted">Add credentials for the gateway to use.</p>
        </header>
        <p className="text-sm leading-relaxed text-muted">
          Dialog content can contain forms, confirmation details, or any other reusable UI.
        </p>
      </div>
    ),
  },
  render: (args) => <InteractiveDialog {...args} />,
} satisfies Meta<typeof Dialog>;

export default meta;

type Story = StoryObj<typeof meta>;

function InteractiveDialog(args: ComponentProps<typeof Dialog>) {
  const [open, setOpen] = useState(args.open);

  return (
    <div className="grid min-h-64 place-items-center">
      {!open ? <Button onClick={() => setOpen(true)}>Open dialog</Button> : null}
      <Dialog
        {...args}
        open={open}
        onOpenChange={(nextOpen) => {
          args.onOpenChange(nextOpen);
          setOpen(nextOpen);
        }}
      />
    </div>
  );
}

export const FormDialog: Story = {};
