'use client';

import {
  type LiveCallDefaults,
  liveLanguages,
  liveVoices,
  type WebSearchStatus,
} from '@jian/contracts';
import { useServiceKey } from '../../components/providers/use-service-key';
import { ProviderLogo } from '../../components/ui/provider-logo';
import { SelectField, surfaceCard } from '../../kit';
import type { Provider } from '../../lib/api';
import { useProviderAccounts } from '../../lib/query/agent';
import { useActions } from '../../lib/workspace';

export function SearchDefault() {
  const { api, busy, mutate } = useActions();
  const { status, change } = useServiceKey(api.webSearch, mutate);
  return (
    <SearchDefaultsField
      status={status}
      busy={busy}
      value={status?.configured && !status.automatic ? status.provider : 'auto'}
      save={(value) => void change(() => api.chooseWebSearch(value), 'Search provider saved.')}
    />
  );
}

export function SearchDefaultsField({
  status,
  busy,
  value,
  save,
}: {
  status: WebSearchStatus | undefined;
  busy: boolean;
  value: 'auto' | 'brave' | 'tavily';
  save: (engine: 'auto' | 'brave' | 'tavily') => void;
}) {
  const choices = status?.connected ?? (status?.configured ? [status.provider] : []);
  return (
    <div className={defaultCard}>
      <SelectField
        label="Web search provider"
        description={
          choices.length
            ? 'Used for web and news searches.'
            : 'Connect a search service under Providers.'
        }
        value={value}
        disabled={busy || !choices.length}
        options={[
          { value: 'auto', label: 'Automatic' },
          ...choices.map((value) => ({
            value,
            label: value === 'brave' ? 'Brave Search' : 'Tavily',
            icon: <ProviderLogo kind={value} size={16} />,
          })),
        ]}
        onValueChange={(value) => {
          if (value === 'auto' || value === 'brave' || value === 'tavily') save(value);
        }}
      />
    </div>
  );
}

export const defaultCard = `${surfaceCard} @container grid min-w-0 grid-cols-1 gap-3 p-4`;
const names = new Intl.DisplayNames(['en'], { type: 'language' });
export function languageOptions(codes: readonly string[], automatic = true) {
  return [
    ...(automatic ? [{ value: '', label: 'Automatic' }] : []),
    ...codes
      .map((value) => ({ value, label: names.of(value) ?? value }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
}

export function LiveCallSettings({ providers }: { providers: Provider[] }) {
  const { api, busy, mutate } = useActions();
  const { status, change } = useServiceKey(api.liveCallDefaults, mutate);
  const save = (next: LiveCallDefaults) =>
    void change(() => api.setLiveCallDefaults(next), 'Live call defaults saved.');
  return <LiveDefaultsField providers={providers} status={status} busy={busy} save={save} />;
}
export function LiveDefaultsField({
  providers,
  status,
  busy,
  save,
}: {
  providers: Provider[];
  status: LiveCallDefaults | undefined;
  busy: boolean;
  save: (next: LiveCallDefaults) => void;
}) {
  const accounts = useProviderAccounts();
  const available = [
    ...accounts,
    ...providers.filter((p) => p.apiKeyEnv && !accounts.some((account) => account.id === p.id)),
  ].filter((p) => !p.revokedAt && p.authMode !== 'codex' && Object.hasOwn(liveVoices, p.kind));
  const selection = status?.mode === 'account' ? status : undefined;
  const options = [
    { value: 'ask', label: 'Choose when calling' },
    { value: 'off', label: 'Off' },
    ...available.map((p) => ({
      value: p.id,
      icon: <ProviderLogo kind={p.kind} size={16} />,
      label: p.label ? `${p.name} · ${p.label}` : p.name,
    })),
  ];
  if (selection && !available.some((p) => p.id === selection.accountId))
    options.push({ value: selection.accountId, label: 'Unavailable account' });
  return (
    <div className={defaultCard}>
      <SelectField
        label="Live call account"
        description="Choose an OpenAI, Gemini or xAI account for live voice."
        disabled={busy || !status}
        value={selection?.accountId ?? status?.mode ?? 'ask'}
        options={options}
        onValueChange={(value) => {
          if (value === 'ask' || value === 'off') return save({ mode: value });
          const account = available.find((p) => p.id === value);
          if (
            account &&
            (account.kind === 'openai' || account.kind === 'google' || account.kind === 'xai')
          )
            save({ mode: 'account', provider: account.kind, accountId: value });
        }}
      />

      {selection && (
        <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
          <SelectField
            label="Spoken language"
            disabled={busy}
            options={languageOptions(liveLanguages)}
            value={selection.language ?? ''}
            onValueChange={(value) =>
              save({ ...selection, language: liveLanguages.find((code) => code === value) })
            }
          />
          <SelectField
            label="Voice"
            disabled={busy}
            options={[
              { value: '', label: 'Provider default' },
              ...liveVoices[selection.provider].map((value) => ({
                value,
                label: value.charAt(0).toUpperCase() + value.slice(1),
              })),
            ]}
            value={selection.voiceId ?? ''}
            onValueChange={(voiceId) => save({ ...selection, voiceId: voiceId || undefined })}
          />
        </div>
      )}
    </div>
  );
}
