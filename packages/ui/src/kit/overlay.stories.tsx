import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ReactNode, useState } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import { ThoughtLine } from '../components/sessions/thought-line';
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

export const ToolError: Story = {
  render: () => (
    <Scene>
      <ThoughtLine
        working={false}
        steps={[
          {
            key: 'read-draft',
            text: 'Reading notes/draft.md',
            status: 'failed',
            note: 'Failed',
            detail: JSON.stringify({
              name: 'Error',
              code: 'ENOENT',
              path: 'notes/draft.md',
              message: 'The draft could not be opened because notes/draft.md does not exist.',
            }),
          },
        ]}
      />
    </Scene>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Agent activity' }));
    await userEvent.click(await canvas.findByRole('button', { name: /Reading notes\/draft\.md/ }));
    const trigger = await canvas.findByRole('button', { name: /Error details for Reading notes/ });
    await userEvent.click(trigger);
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Tool error: Reading notes/draft.md',
    });
    await expect(dialog).toHaveTextContent('ENOENT');
    await expect(within(dialog).queryByRole('switch', { name: 'Wrap lines' })).toBeNull();
    await expect(within(dialog).getByRole('button', { name: 'Copy the code' })).toBeVisible();
    await expect(within(dialog).getByText('json', { exact: true })).toBeVisible();
    const body = dialog.querySelector<HTMLElement>('.code-block-body');
    const number = body?.querySelector('.code-diff-number');
    if (!body || !number) throw new Error('Missing code or line numbers');
    const left = body.getBoundingClientRect().left;
    await expect(number.getBoundingClientRect().left).toBeCloseTo(left);
    body.scrollLeft = body.scrollWidth;
    await expect(number.getBoundingClientRect().left).toBeCloseTo(left);
    body.scrollLeft = 0;

    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await waitFor(() => expect(dialog).not.toHaveAttribute('data-starting-style'));
      const close = within(dialog).getByRole('button', { name: 'OK' });
      close.click();
      await waitFor(() => expect(dialog).toHaveAttribute('data-ending-style'));
      await expect(dialog).toHaveTextContent('ENOENT');
      await expect(dialog).toContainElement(close);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      // Leave the error open for visual review.
      await userEvent.click(trigger);
    }
  },
};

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
