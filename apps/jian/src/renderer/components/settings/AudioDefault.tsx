import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useId } from 'react';
import { providersQuery } from '../../queries/providers';
import { ProviderMark } from '../providers/ProviderMark';
import { Card } from '../ui/Card';
import { Select, type SelectOption } from '../ui/Select';
import { DefaultFieldLabel } from './DefaultFieldLabel';

export function AudioDefault({
  gatewayId,
  selected,
  disabled,
  loading: loadingDefaults = false,
  action,
  onChange,
}: {
  gatewayId: string;
  selected: string | null;
  disabled: boolean;
  loading?: boolean;
  action?: ReactNode;
  onChange: (accountId: string | null) => void;
}) {
  const id = useId();
  const accounts = useQuery(providersQuery(gatewayId));
  const available = (accounts.data ?? []).filter(
    (account) =>
      account.active &&
      account.mode === 'api' &&
      ['google', 'groq', 'openai', 'openrouter', 'xai'].includes(account.provider),
  );
  const options: SelectOption[] = [
    { value: '', label: 'Off' },
    ...available.map(({ id: value, label, provider }) => ({
      value,
      label,
      icon: <ProviderMark kind={provider} size={16} />,
    })),
  ];
  if (selected && !available.some((account) => account.id === selected)) {
    options.push({ value: selected, label: 'Unavailable account' });
  }
  return (
    <Card className="grid gap-2">
      <DefaultFieldLabel fieldId={id} action={action}>
        Transcription account
      </DefaultFieldLabel>
      <p className="text-sm text-muted">
        Used to transcribe recordings. Models with audio input can read supported files directly.
      </p>
      <Select
        id={id}
        label="Transcription account"
        look="field"
        options={options}
        value={selected ?? ''}
        loading={loadingDefaults || accounts.isPending}
        disabled={disabled || accounts.isError}
        onChange={(value) => {
          if (value !== (selected ?? '')) onChange(value || null);
        }}
      />
      {!loadingDefaults && !accounts.isPending && !accounts.isError && !available.length ? (
        <p className="text-xs text-muted">
          Connect a Gemini, Groq, OpenAI, OpenRouter, or xAI API account in Providers.
        </p>
      ) : null}
      {accounts.isError ? (
        <p role="alert" className="text-sm text-bad">
          {accounts.error.message}
        </p>
      ) : null}
    </Card>
  );
}
