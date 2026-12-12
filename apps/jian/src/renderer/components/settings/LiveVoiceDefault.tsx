import { type GetGatewayDefaultsResponse, listLiveVoiceOptions } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { gatewayRequest, readJson } from '../../api/client';
import { availableLiveAccounts } from '../../lib/live-voice/options';
import { gatewayKey } from '../../queries/gateway';
import { providersQuery } from '../../queries/providers';
import { speechVoicesQuery } from '../../queries/speech-voices';
import { ProviderMark } from '../providers/ProviderMark';
import type { SelectOption } from '../ui/Select';
import { VoiceDefaultsCard } from './VoiceDefaultsCard';
import { spokenLanguageOptions, voiceSelectOptions } from './voice-default-options';

type LiveDefault = GetGatewayDefaultsResponse['liveVoice'];
type Selection = Extract<LiveDefault, { accountId: string }>;
type Language = NonNullable<Selection['language']>;

export function LiveVoiceDefault({
  gatewayId,
  selection,
  disabled,
  loading,
  action,
  onChange,
}: {
  gatewayId: string;
  selection: LiveDefault;
  disabled: boolean;
  loading: boolean;
  action?: ReactNode;
  onChange: (value: LiveDefault) => void;
}) {
  const saved = selection && 'accountId' in selection ? selection : null;
  const setting = saved?.accountId ?? (selection ? 'off' : '');
  const accounts = useQuery(providersQuery(gatewayId));
  const options = useQuery({
    queryKey: [...gatewayKey(gatewayId), 'live-voice-options'],
    queryFn: ({ signal }) => readJson(listLiveVoiceOptions(gatewayRequest(gatewayId, signal))),
    enabled: Boolean(saved),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const available = availableLiveAccounts(accounts.data);
  const selected = available.find(
    ({ id, provider }) => id === saved?.accountId && provider === saved.provider,
  );
  const xai = selected?.provider === 'xai';
  const catalog = useQuery(
    speechVoicesQuery(gatewayId, xai ? { provider: 'xai', accountId: selected.id } : undefined),
  );
  const accountOptions: SelectOption[] = [
    { value: '', label: 'Choose when calling' },
    { value: 'off', label: 'Off' },
    ...available.map(({ id, provider, label }) => ({
      value: id,
      label,
      icon: <ProviderMark kind={provider} size={16} />,
    })),
  ];
  if (saved && !selected)
    accountOptions.push({ value: saved.accountId, label: 'Unavailable account' });

  const presetVoices =
    saved && saved.provider !== 'xai' ? (options.data?.voices[saved.provider] ?? []) : [];
  const voices = xai
    ? (catalog.data ?? [])
    : presetVoices.map((id) => ({ id, label: id.charAt(0).toUpperCase() + id.slice(1) }));
  const voiceQuery = xai ? catalog : options;

  return (
    <VoiceDefaultsCard
      action={action}
      account={{
        label: 'Live call account',
        description: 'Choose the API account used for calls from the chat toolbar.',
        options: accountOptions,
        value: setting,
        loading: loading || accounts.isPending,
        disabled: disabled || accounts.isError,
        onChange(value) {
          if (value === setting) return;
          if (value === 'off') onChange({ disabled: true });
          else if (!value) onChange(null);
          else {
            const account = available.find(({ id }) => id === value);
            if (account)
              onChange({
                provider: account.provider,
                accountId: account.id,
                language: saved?.language,
                voiceId: saved?.provider === account.provider ? saved.voiceId : undefined,
              });
          }
        },
      }}
      choices={
        saved && selected
          ? {
              language: {
                value: saved.language ?? '',
                options: spokenLanguageOptions(
                  options.data?.languages.map(({ id }) => id) ?? [],
                  '',
                ),
                loading: options.isPending,
                disabled: disabled || options.isError,
                onChange(value) {
                  if (value !== (saved.language ?? ''))
                    onChange({ ...saved, language: (value || undefined) as Language | undefined });
                },
              },
              voice: {
                value: saved.voiceId ?? '',
                options: [
                  { value: '', label: 'Provider default' },
                  ...voiceSelectOptions(voices, saved.voiceId),
                ],
                loading: voiceQuery.isPending,
                disabled: disabled || voiceQuery.isError,
                onChange(value) {
                  if (value !== (saved.voiceId ?? ''))
                    onChange({ ...saved, voiceId: value || undefined });
                },
              },
              retryVoices: voiceQuery.isError ? () => void voiceQuery.refetch() : undefined,
            }
          : undefined
      }
    >
      {accounts.isError ? (
        <p role="alert" className="text-sm text-bad">
          {accounts.error.message}
        </p>
      ) : null}
      {xai && options.isError ? (
        <button
          type="button"
          className="justify-self-start text-sm text-bad underline"
          onClick={() => void options.refetch()}
        >
          Could not load languages. Retry
        </button>
      ) : null}
      {!accounts.isPending && !accounts.isError && !available.length ? (
        <p className="text-xs text-muted">
          Connect a Gemini, OpenAI, or xAI API account in Providers.
        </p>
      ) : null}
    </VoiceDefaultsCard>
  );
}
