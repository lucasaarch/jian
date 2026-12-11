import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { ImportCandidates } from './ImportCandidates';

const meta = {
  title: 'Components/Import Candidates',
  component: ImportCandidates,
  args: {
    candidates: [
      { id: 'notes', kind: 'mcp', name: 'Project Notes' },
      { id: 'review', kind: 'skill', name: 'Meeting Review' },
      {
        id: 'bench',
        kind: 'mcp',
        name: 'Local Workbench',
        issue: 'Only Streamable HTTP MCP servers can be imported.',
      },
    ],
    selection: [],
    outcomes: new Map(),
    onToggle: fn(),
  },
} satisfies Meta<typeof ImportCandidates>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Preview: Story = {
  render: function SelectableCandidates(args) {
    const [selection, setSelection] = useState<string[]>([]);
    return (
      <ImportCandidates
        {...args}
        selection={selection}
        onToggle={(id, checked) =>
          setSelection((current) =>
            checked ? [...current, id] : current.filter((selected) => selected !== id),
          )
        }
      />
    );
  },
  play: async ({ canvas }) => {
    const available = canvas.getByRole('checkbox', { name: 'Meeting Review' });
    await userEvent.click(available);
    await expect(available).toBeChecked();

    const unavailable = canvas.getByRole('checkbox', { name: 'Local Workbench' });
    await expect(unavailable).toBeDisabled();
    await expect(unavailable).toHaveAccessibleDescription(
      'Only Streamable HTTP MCP servers can be imported.',
    );
  },
};

export const Results: Story = {
  args: {
    outcomes: new Map([
      ['notes', 'imported'],
      ['review', 'skipped'],
    ]),
  },
  play: async ({ canvas }) => {
    const imported = canvas.getByRole('checkbox', { name: 'Project Notes' });
    const skipped = canvas.getByRole('checkbox', { name: 'Meeting Review' });
    await expect(imported).toBeDisabled();
    await expect(imported).toHaveAccessibleDescription('Imported');
    await expect(skipped).toBeDisabled();
    await expect(skipped).toHaveAccessibleDescription('Skipped');
  },
};
