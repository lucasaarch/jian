import { type GetGatewayDefaultsResponse, listSpeechVoices } from '@jian/protocol';
import { skipToken, useQuery } from '@tanstack/react-query';
import { type ReactNode, useId } from 'react';
import { gatewayRequest, readJson } from '../../api/client';
import { gatewayKey } from '../../queries/gateway';
import { providersQuery } from '../../queries/providers';
import { ProviderMark } from '../providers/ProviderMark';
import { Card } from '../ui/Card';
import { Select, type SelectOption } from '../ui/Select';
import { DefaultFieldLabel } from './DefaultFieldLabel';

type SpeechSelection = NonNullable<GetGatewayDefaultsResponse['speech']>;
const defaultVoices = {
  google: 'Kore',
  groq: 'hannah',
  openai: 'marin',
  openrouter: 'eve',
  xai: 'eve',
} satisfies Record<SpeechSelection['provider'], string>;
const xaiLanguages = [
  'en',
  'ar-EG',
  'ar-SA',
  'ar-AE',
  'bn',
  'zh',
  'fr',
  'de',
  'hi',
  'id',
  'it',
  'ja',
  'ko',
  'pt-BR',
  'pt-PT',
  'ru',
  'es-MX',
  'es-ES',
  'tr',
  'vi',
];
const multilingual = [
  ...xaiLanguages,
  'af',
  'ca',
  'cs',
  'da',
  'nl',
  'fi',
  'el',
  'he',
  'hu',
  'ms',
  'no',
  'pl',
  'ro',
  'sk',
  'sv',
  'ta',
  'th',
  'uk',
];
const languageNames = new Intl.DisplayNames('en', { type: 'language' });

function supportsSpeech(provider: string): provider is SpeechSelection['provider'] {
  return Object.hasOwn(defaultVoices, provider);
}

export function SpeechDefault({
  gatewayId,
  selection,
  disabled,
  loading = false,
  action,
  onChange,
}: {
  gatewayId: string;
  selection: SpeechSelection | null;
  disabled: boolean;
  loading?: boolean;
  action?: ReactNode;
  onChange: (selection: SpeechSelection | null) => void;
}) {
  const accountLabel = useId();
  const voiceLabel = useId();
  const languageLabel = useId();
  const accounts = useQuery(providersQuery(gatewayId));
  const available: (SpeechSelection & { label: string })[] = [];
  for (const account of accounts.data ?? []) {
    const { provider } = account;
    if (account.active && account.mode === 'api' && supportsSpeech(provider)) {
      available.push({
        provider,
        accountId: account.id,
        voiceId: defaultVoices[provider],
        label: account.label,
      });
    }
  }
  const selected = available.find(
    ({ accountId, provider }) =>
      accountId === selection?.accountId && provider === selection.provider,
  );
  const voices = useQuery({
    queryKey: [...gatewayKey(gatewayId), 'speech-voices', selected?.provider, selected?.accountId],
    queryFn: selected
      ? ({ signal }) =>
          readJson(
            listSpeechVoices({
              ...gatewayRequest(gatewayId, signal),
              query: { provider: selected.provider, accountId: selected.accountId },
            }),
          )
      : skipToken,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const options: SelectOption[] = [
    { value: '', label: 'Off' },
    ...available.map(({ accountId, provider, label }) => ({
      value: accountId,
      label,
      icon: <ProviderMark kind={provider} size={16} />,
    })),
  ];
  if (selection && !selected)
    options.push({ value: selection.accountId, label: 'Unavailable account' });

  const groq = selected?.provider === 'groq';
  const language = selection?.language ?? (groq ? 'en' : 'auto');
  const codes = groq
    ? ['en', 'ar-SA']
    : selected?.provider === 'xai' || selected?.provider === 'openrouter'
      ? xaiLanguages
      : multilingual;
  const languageOptions = codes
    .map((value) => ({ value, label: languageNames.of(value) ?? value }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (!groq) languageOptions.unshift({ value: 'auto', label: 'Automatic' });

  const matchingVoices = (voices.data ?? []).filter(
    (voice) => !groq || voice.language === language,
  );
  const voiceOptions = [
    ...new Map(matchingVoices.map(({ id, label }) => [id, { value: id, label }])).values(),
  ];
  if (selection && !voiceOptions.some(({ value }) => value === selection.voiceId)) {
    voiceOptions.unshift({ value: selection.voiceId, label: selection.voiceId });
  }
  return (
    <Card className="grid gap-4">
      <div className="grid gap-2">
        <DefaultFieldLabel fieldId={accountLabel} action={action}>
          Voice reply account
        </DefaultFieldLabel>
        <p className="text-sm text-muted">Choose an API account to generate voice replies.</p>
        <Select
          id={accountLabel}
          label="Voice reply account"
          look="field"
          options={options}
          value={selection?.accountId ?? ''}
          loading={loading || accounts.isPending}
          disabled={disabled || accounts.isError}
          onChange={(value) => {
            if (value === (selection?.accountId ?? '')) return;
            const next = available.find(({ accountId }) => accountId === value);
            onChange(
              next
                ? {
                    accountId: next.accountId,
                    provider: next.provider,
                    voiceId: next.voiceId,
                    ...(next.provider === 'groq' ? { language: 'en' } : {}),
                  }
                : null,
            );
          }}
        />
      </div>
      {selection && selected ? (
        <>
          <div className="grid gap-2">
            <label htmlFor={languageLabel} className="text-sm font-semibold">
              Spoken language
            </label>
            <Select
              id={languageLabel}
              label="Spoken language"
              look="field"
              value={language}
              options={languageOptions}
              disabled={disabled}
              onChange={(language) => {
                if (language === (selection.language ?? (groq ? 'en' : 'auto'))) return;
                const voiceId = groq
                  ? (voices.data?.find((voice) => voice.language === language)?.id ??
                    (language === 'en' ? 'hannah' : 'aisha'))
                  : selection.voiceId;
                onChange({ ...selection, language, voiceId });
              }}
            />
          </div>
          <div className="grid gap-2">
            <label htmlFor={voiceLabel} className="text-sm font-semibold">
              Voice
            </label>
            <Select
              id={voiceLabel}
              label="Voice"
              look="field"
              options={voiceOptions}
              value={selection.voiceId}
              loading={voices.isPending}
              disabled={disabled || voices.isError}
              onChange={(voiceId) => {
                if (voiceId !== selection.voiceId) onChange({ ...selection, voiceId });
              }}
            />
            {voices.isError ? (
              <button
                type="button"
                className="justify-self-start text-sm text-bad underline"
                onClick={() => void voices.refetch()}
              >
                Could not load voices. Retry
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </Card>
  );
}
