import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { type IdentityDraft, IdentityStep } from './IdentityStep';

const emptyDraft: IdentityDraft = { name: '', avatar: null, roleId: null };

const meta = {
  title: 'Components/Agent Creation/Identity Step',
  component: IdentityStep,
  args: {
    draft: emptyDraft,
    change: () => {},
    busy: false,
  },
} satisfies Meta<typeof IdentityStep>;

export default meta;

type Story = StoryObj<typeof meta>;

function EditableIdentityStep({ initialDraft = emptyDraft }: { initialDraft?: IdentityDraft }) {
  const [draft, setDraft] = useState(initialDraft);

  return (
    <div className="w-full max-w-[800px] text-ink">
      <IdentityStep draft={draft} change={setDraft} busy={false} />
    </div>
  );
}

export const CreateAgent: Story = {
  render: () => <EditableIdentityStep />,
};

export const RoleSelected: Story = {
  render: () => (
    <EditableIdentityStep
      initialDraft={{ ...emptyDraft, name: 'Mira', roleId: 'research-partner' }}
    />
  ),
};

export const NameWithSpace: Story = {
  render: () => (
    <EditableIdentityStep
      initialDraft={{ ...emptyDraft, name: 'Jian Lucas', roleId: 'personal-assistant' }}
    />
  ),
};

export const LongAgentName: Story = {
  render: () => (
    <EditableIdentityStep
      initialDraft={{
        ...emptyDraft,
        name: 'The Remarkably Thoughtful Research Partner',
        roleId: 'research-partner',
      }}
    />
  ),
};

export const Saving: Story = {
  args: {
    draft: { ...emptyDraft, name: 'Mira', roleId: 'developer' },
    busy: true,
  },
};
