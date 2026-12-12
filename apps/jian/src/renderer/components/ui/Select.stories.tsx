import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen, waitFor } from 'storybook/test';
import { Select } from './Select';

const options = [
  { value: 'developer', label: 'Developer', keywords: 'software code' },
  { value: 'researcher', label: 'Research partner' },
  { value: 'writer', label: 'Writing partner' },
];

function Example({ multiple = false, loading = false }: { multiple?: boolean; loading?: boolean }) {
  const [single, setSingle] = useState<string | null>(null);
  const [values, setValues] = useState<string[]>([]);
  const props = {
    label: 'Role',
    searchLabel: 'Search roles',
    options,
    loading,
    look: 'field' as const,
  };
  return (
    <div className="w-72 max-w-full">
      {multiple ? (
        <Select {...props} multiple value={values} onChange={setValues} />
      ) : (
        <Select {...props} value={single} onChange={setSingle} />
      )}
    </div>
  );
}

const meta = { title: 'Components/Select', component: Example } satisfies Meta<typeof Example>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Search: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('combobox', { name: /Role:/ }));
    const search = await screen.findByRole('combobox', { name: 'Search roles' });
    await userEvent.type(search, 'software');
    await expect(
      screen.queryByRole('option', { name: 'Research partner' }),
    ).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('option', { name: 'Developer' }));
    await expect(canvas.getByRole('combobox', { name: 'Role: Developer' })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  },
};

export const Multiple: Story = {
  args: { multiple: true },
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole('combobox', { name: /Role:/ });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole('option', { name: 'Developer' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Writing partner' }));
    await expect(trigger).toHaveAccessibleName('Role: Developer, Writing partner');
    await userEvent.click(screen.getByRole('option', { name: 'Developer' }));
    await expect(trigger).toHaveAccessibleName('Role: Writing partner');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  },
};

export const Loading: Story = {
  args: { loading: true },
  play: async ({ canvas }) => {
    const trigger = canvas.getByRole('combobox', { name: 'Role: Loading' });
    await expect(trigger).toBeDisabled();
    await expect(trigger).toHaveAttribute('aria-busy', 'true');
    await expect(trigger).toHaveTextContent(/^$/);
  },
};
