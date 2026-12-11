import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { providersQuery } from '../../queries/providers';
import { ProviderMark } from '../providers/ProviderMark';
import { Card } from '../ui/Card';
import { Select, type SelectOption } from '../ui/Select';

export function AudioDefault({
  gatewayId,
  selected,
  disabled,
  onChange,
}: {
  gatewayId: string;
  selected: string | null;
  disabled: boolean;
  onChange: (accountId: string | null) => void;
}) {
  const id = useId();
  const accounts = useQuery(providersQuery(gatewayId));
  const available = (accounts.data ?? []).filter(
    (account) => account.active && account.mode === 'api' && account.provider === 'xai',
  );
  const options: SelectOption[] = [
    { value: '', label: 'Off' },
    ...available.map(({ id: value, label }) => ({
      value,
      label,
      icon: <ProviderMark kind="xai" size={16} />,
    })),
  ];
  if (selected && !available.some((account) => account.id === selected)) {
    options.push({ value: selected, label: 'Unavailable account' });
  }
  return (
    <Card className="grid gap-2">
      <label htmlFor={id} className="text-sm font-semibold">
        Audio account
      </label>
      <p className="text-sm text-muted">
        Used for transcription and voice replies. Models with audio input can read supported files
        directly.
      </p>
      <Select
        id={id}
        label="Audio account"
        look="field"
        options={options}
        value={selected ?? ''}
        disabled={disabled || accounts.isPending || accounts.isError}
        onChange={(value) => {
          if (value !== (selected ?? '')) onChange(value || null);
        }}
      />
      {!accounts.isPending && !accounts.isError && !available.length ? (
        <p className="text-xs text-muted">Connect an xAI API account in Providers.</p>
      ) : null}
      {accounts.isError ? (
        <p role="alert" className="text-sm text-bad">
          {accounts.error.message}
        </p>
      ) : null}
    </Card>
  );
}
