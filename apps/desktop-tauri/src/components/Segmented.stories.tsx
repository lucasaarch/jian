import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Segmented } from './Segmented';

const credentialOptions = [
  { value: 'api', label: 'API key' },
  { value: 'subscription', label: 'Subscription token' },
] satisfies { value: 'api' | 'subscription'; label: string }[];

const meta = {
  title: 'Components/Segmented',
  component: Segmented,
  args: {
    label: 'Credential type',
    value: 'api',
    options: credentialOptions,
    onChange: () => {},
  },
} satisfies Meta<typeof Segmented>;

export default meta;

type Story = StoryObj<typeof meta>;

function InteractiveSegmented({ flat = false }: { flat?: boolean }) {
  const [value, setValue] = useState<'api' | 'subscription'>('api');

  return (
    <div className="grid justify-items-center gap-3 text-ink">
      <Segmented
        label="Credential type"
        value={value}
        options={credentialOptions}
        flat={flat}
        onChange={setValue}
      />
      <p className="text-xs text-muted">Selected: {value}</p>
    </div>
  );
}

export const CredentialTypes: Story = {
  render: () => <InteractiveSegmented />,
};

export const FlatTabs: Story = {
  render: () => <InteractiveSegmented flat />,
};
