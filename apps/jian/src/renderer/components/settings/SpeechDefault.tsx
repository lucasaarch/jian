import type { GetGatewayDefaultsResponse } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { providersQuery } from '../../queries/providers';
import { speechVoicesQuery } from '../../queries/speech-voices';
import { ProviderMark } from '../providers/ProviderMark';
import type { SelectOption } from '../ui/Select';
import { VoiceDefaultsCard } from './VoiceDefaultsCard';
import { spokenLanguageOptions, voiceSelectOptions } from './voice-default-options';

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
  const voices = useQuery(
    speechVoicesQuery(
      gatewayId,
      selected ? { provider: selected.provider, accountId: selected.accountId } : undefined,
    ),
  );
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
  const matchingVoices = (voices.data ?? []).filter(
    (voice) => !groq || voice.language === language,
  );
  return (
    <VoiceDefaultsCard
      action={action}
      account={{
        label: 'Voice reply account',
        description: 'Choose an API account to generate voice replies.',
        options,
        value: selection?.accountId ?? '',
        loading: loading || accounts.isPending,
        disabled: disabled || accounts.isError,
        onChange(value) {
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
        },
      }}
      choices={
        selection && selected
          ? {
              language: {
                value: language,
                options: spokenLanguageOptions(codes, groq ? undefined : 'auto'),
                disabled,
                onChange(value) {
                  if (value === language) return;
                  const voiceId = groq
                    ? (voices.data?.find((voice) => voice.language === value)?.id ??
                      (value === 'en' ? 'hannah' : 'aisha'))
                    : selection.voiceId;
                  onChange({ ...selection, language: value, voiceId });
                },
              },
              voice: {
                value: selection.voiceId,
                options: voiceSelectOptions(matchingVoices, selection.voiceId),
                loading: voices.isPending,
                disabled: disabled || voices.isError,
                onChange(voiceId) {
                  if (voiceId !== selection.voiceId) onChange({ ...selection, voiceId });
                },
              },
              retryVoices: voices.isError ? () => void voices.refetch() : undefined,
            }
          : undefined
      }
    />
  );
}
