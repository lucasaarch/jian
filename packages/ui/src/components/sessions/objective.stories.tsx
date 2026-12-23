import type { Meta, StoryObj } from '@storybook/react-vite';
import { SessionObjective } from './objective';

const meta = { title: 'ChatHistory/Objective' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Done: Story = {
  render: () => (
    <main className="flex min-h-48 items-start gap-2 p-8">
      <SessionObjective
        objective={{
          status: 'done',
          text: 'Synchronize branch pdf from OhApi with production and publish it, preserving existing remote changes and checking the result.',
          note: 'The remote branch was already ahead by 30 commits. The local changes were reapplied and verified.',
          updatedAt: new Date(0).toISOString(),
          continuations: 0,
        }}
      />
    </main>
  ),
};
