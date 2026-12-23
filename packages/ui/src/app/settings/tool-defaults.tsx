'use client';

import {
  type LiveCallDefaults,
  liveLanguages,
  liveVoices,
  type WebSearchStatus,
} from '@jian/contracts';
import { useServiceKey } from '../../components/providers/use-service-key';
import { ProviderLogo } from '../../components/ui/provider-logo';
import { SelectField, SwitchControl, surfaceCard } from '../../kit';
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
      value={status?.configured && !status.automatic ? status.provider : ''}
      save={(value) => void change(() => api.chooseWebSearch(value), 'Search provider saved.')}
      enabled={status?.enabled ?? true}
      setEnabled={(enabled) =>
        void change(() => api.setWebSearchEnabled(enabled), 'Web search preference saved.')
      }
    />
  );
}

export function SearchDefaultsField({
  status,
  busy,
  value,
  save,
  enabled,
  setEnabled,
}: {
  status: WebSearchStatus | undefined;
  busy: boolean;
  value: '' | 'brave' | 'tavily';
  save: (engine: 'brave' | 'tavily') => void;
  enabled?: boolean;
  setEnabled?: (enabled: boolean) => void;
}) {
  const choices = status?.connected ?? (status?.configured ? [status.provider] : []);
  return (
    <div className={defaultCard}>
      {setEnabled && (
        <DefaultCardHeading
          title="Web Search Provider"
          description={
            choices.length
              ? 'Used for web and news searches.'
              : 'Connect a search service under Providers.'
          }
          enabled={enabled ?? true}
          busy={busy}
          toggle={setEnabled}
        />
      )}
      {(!setEnabled || enabled !== false) && (
        <SelectField
          label={setEnabled ? 'Provider' : 'Web search provider'}
          placeholder="Automatic"
          value={value}
          disabled={busy || enabled === false || !choices.length}
          options={[
            ...choices.map((value) => ({
              value,
              label: value === 'brave' ? 'Brave Search' : 'Tavily',
              icon: <ProviderLogo kind={value} size={16} />,
            })),
          ]}
          onValueChange={(value) => {
            if (value === 'brave' || value === 'tavily') save(value);
          }}
        />
      )}
    </div>
  );
}

export const defaultCard = `${surfaceCard} @container grid min-w-0 grid-cols-1 gap-3 p-4`;

export function DefaultCardHeading({
  title,
  description,
  enabled,
  busy,
  toggle,
}: {
  title: string;
  description: string;
  enabled: boolean;
  busy: boolean;
  toggle: (enabled: boolean) => void;
}) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-4">
      <div className="grid min-w-0 gap-1">
        <h3 className="text-[13px] font-medium text-ink">{title}</h3>
        <p className="text-xs leading-relaxed text-muted">{description}</p>
      </div>
      <SwitchControl
        label={`Turn ${title} ${enabled ? 'off' : 'on'}`}
        checked={enabled}
        disabled={busy}
        onCheckedChange={toggle}
      />
    </div>
  );
}

const names = new Intl.DisplayNames(['en'], { type: 'language' });
export function languageOptions(codes: readonly string[], automatic = true) {
  return [
    ...(automatic ? [{ value: '', label: 'Automatic' }] : []),
    ...codes
      .map((value) => ({ value, label: names.of(value) ?? value }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
}

export function LiveDefaultsField({
  providers,
  status,
  busy,
  save,
  activation = false,
}: {
  providers: Provider[];
  status: LiveCallDefaults | undefined;
  busy: boolean;
  save: (next: LiveCallDefaults) => void;
  activation?: boolean;
}) {
  const accounts = useProviderAccounts();
  const available = [
    ...accounts,
    ...providers.filter((p) => p.apiKeyEnv && !accounts.some((account) => account.id === p.id)),
  ].filter((p) => !p.revokedAt && p.authMode !== 'codex' && Object.hasOwn(liveVoices, p.kind));
  const enabled = status?.mode !== 'off';
  const savedAccount =
    status?.mode === 'account'
      ? status
      : status?.mode === 'off' && status.resume?.mode === 'account'
        ? status.resume
        : undefined;
  const selection = savedAccount;
  const options = [
    { value: 'ask', label: 'Choose when calling' },
    ...(!activation ? [{ value: 'off', label: 'Off' }] : []),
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
      {activation && (
        <DefaultCardHeading
          title="Live Calls"
          description="Choose an account and voice settings for live conversations."
          enabled={enabled}
          busy={busy || !status}
          toggle={(next) => {
            if (next) {
              save(status?.mode === 'off' && status.resume ? status.resume : { mode: 'ask' });
              return;
            }
            const resume = status?.mode === 'account' ? status : undefined;
            save({ mode: 'off', ...(resume ? { resume } : {}) });
          }}
        />
      )}
      {(!activation || enabled) && (
        <SelectField
          label={activation ? 'Account' : 'Live call account'}
          {...(!activation
            ? { description: 'Choose an OpenAI, Gemini or xAI account for live voice.' }
            : {})}
          disabled={busy || !status || (activation && !enabled)}
          value={
            savedAccount?.accountId ??
            (activation && status?.mode === 'off' ? 'ask' : (status?.mode ?? 'ask'))
          }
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
      )}

      {(!activation || enabled) && selection && (
        <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
          <SelectField
            label="Spoken language"
            disabled={busy || (activation && !enabled)}
            options={languageOptions(liveLanguages)}
            value={selection.language ?? ''}
            onValueChange={(value) =>
              save({ ...selection, language: liveLanguages.find((code) => code === value) })
            }
          />
          <SelectField
            label="Voice"
            disabled={busy || (activation && !enabled)}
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
