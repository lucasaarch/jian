import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ReactNode, useState } from 'react';
import { Action } from './action';
import { ConfirmDialog } from './confirm-dialog';
import { RenameDialog } from './rename-dialog';

const meta = { title: 'Kit/Overlay' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Scene({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto grid max-w-2xl gap-3 p-8">
      <h1 className="text-lg font-semibold">Atlas workspace</h1>
      <p className="text-muted">Review the latest changes to the draft.</p>
      <div className="justify-self-start">{children}</div>
    </main>
  );
}

function ConfirmationPreview() {
  const [open, setOpen] = useState(true);
  return (
    <Scene>
      <Action onClick={() => setOpen(true)}>Delete draft</Action>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete this draft?"
        action="Delete draft"
        run={() => setOpen(false)}
      >
        This permanently deletes the draft. Published copies are not affected.
      </ConfirmDialog>
    </Scene>
  );
}

export const Confirmation: Story = { render: () => <ConfirmationPreview /> };

function FormPreview() {
  const [open, setOpen] = useState(true);
  const [name, setName] = useState('Release notes');
  return (
    <Scene>
      <Action onClick={() => setOpen(true)}>Rename {name}</Action>
      <RenameDialog
        open={open}
        onOpenChange={setOpen}
        name={name}
        renaming={{
          what: 'Artifact',
          maxLength: 80,
          rename: async (next) => {
            setName(next);
            return true;
          },
        }}
      />
    </Scene>
  );
}

export const Form: Story = { render: () => <FormPreview /> };
