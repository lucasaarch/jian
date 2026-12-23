'use client';

import { speechLanguages, voicesForGroq, xaiLanguages } from '@jian/contracts';
import { type Role, roles } from '../../components/providers/catalog';
import {
  choiceOf,
  describeRole,
  modelChoices,
  pickModel,
  voiceOptions,
} from '../../components/providers/role-choices';
import { useModelDefaults } from '../../components/providers/use-model-defaults';
import { ProviderLogo } from '../../components/ui/provider-logo';
import {
  type FieldOption,
  SelectField,
  SettingsPageSkeleton,
  Skeleton,
  surfaceCard,
} from '../../kit';
import { useActions } from '../../lib/workspace';
import { defaultCard, LiveCallSettings, languageOptions, SearchDefault } from './tool-defaults';

export const fields = {
  conversation: [
    'Conversation model',
    'Used for new conversations unless a model is chosen explicitly.',
  ],
  channel: ['Channels', 'Used for WhatsApp, Telegram and webhook replies.'],
  image: ['Image generation model', 'Choose a model to generate images.'],
  audio: [
    'Transcription account',
    'Choose an API account to transcribe voice notes and audio files.',
  ],
  speech: ['Voice reply account', 'Choose an API account to generate voice replies.'],
} as const;

export function CapabilitiesWaiting() {
  return (
    <SettingsPageSkeleton label="Loading defaults…">
      {roles.map(({ key }) => (
        <div key={key} className={surfaceCard}>
          <Skeleton className="h-28 w-full" />
        </div>
      ))}
    </SettingsPageSkeleton>
  );
}

export function CapabilitiesPage() {
  const { api, busy } = useActions();
  const defaults = useModelDefaults(api);
  const field = (role: Role) => <DefaultField role={role} defaults={defaults} busy={busy} />;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      {field('conversation')}
      {field('channel')}
      <section aria-label="AI tools" className="grid grid-cols-1 gap-4">
        <h2 className="text-xs font-medium text-muted">AI tools</h2>
        <SearchDefault />
        {field('image')}
        {field('audio')}
        {field('speech')}
        <LiveCallSettings providers={defaults.configured} />
      </section>
    </div>
  );
}

const preferredModels = [
  'gpt-4o-mini-transcribe',
  'whisper-large-v3-turbo',
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-3.7-flash',
  'gemini-2.5-flash',
  'gpt-4o-mini-tts',
  'canopylabs/orpheus-v1-english',
];
export function DefaultField({
  role,
  busy,
  defaults,
}: {
  role: Role;
  busy: boolean;
  defaults: Pick<
    ReturnType<typeof useModelDefaults>,
    'catalog' | 'configured' | 'values' | 'change'
  >;
}) {
  const { values, change, catalog, configured } = defaults;
  const value = values[role];
  const { provider, selected, allowed, list } = describeRole(value, catalog, configured);
  const choices = modelChoices(role, catalog, configured);
  const audio = role === 'audio' || role === 'speech';
  const chat = role === 'conversation' || role === 'channel';
  const current = choiceOf(value.providerId, value.modelId);
  const [label, description] = fields[role];
  const options: FieldOption[] = [
    {
      value: '',
      label: chat ? (role === 'conversation' ? 'No default' : 'Use conversation model') : 'Off',
    },
  ];
  for (const account of configured) {
    const models = choices.filter((item) => item.value.startsWith(`${account.id}:`));
    if (!models.length) continue;
    const icon = <ProviderLogo kind={account.kind} size={16} />;
    if (audio) options.push({ value: account.id, label: account.label || account.name, icon });
    else for (const model of models) options.push({ ...model, icon });
  }
  // Legacy null means provider fallback. Off must be an explicit write.
  const fallback = !chat && !value.disabled && !current;
  if (fallback) options.unshift({ value: 'automatic', label: 'Automatic' });
  const chosen = fallback ? 'automatic' : audio ? value.providerId : current;
  if (chosen && !options.some((item) => item.value === chosen))
    options.push({
      value: chosen,
      label: audio ? 'Unavailable account' : `${value.modelId} (unavailable)`,
    });
  const models = choices.filter((item) => item.value.startsWith(`${value.providerId}:`));
  const select = (key: string) => {
    const patch = pickModel(key || (chat ? '' : 'disabled'), catalog);
    const kind = configured.find((p) => p.id === patch.providerId)?.kind;
    if (role === 'speech' && kind) {
      patch.voiceName =
        kind === 'google'
          ? 'Kore'
          : kind === 'xai'
            ? 'eve'
            : kind === 'openai'
              ? patch.modelId?.startsWith('tts-1')
                ? 'nova'
                : 'marin'
              : voicesForGroq(patch.modelId ?? '')?.[0];
    }
    change(role, patch);
  };
  const voices = provider ? voiceOptions(provider.kind, value.modelId, selected?.voices) : [];
  const groq = provider?.kind === 'groq';
  const languages = groq
    ? ['en', 'ar-SA'].filter((code) =>
        models.some((item) => item.value.endsWith(code === 'en' ? 'english' : 'saudi')),
      )
    : provider?.kind === 'xai'
      ? xaiLanguages
      : speechLanguages;
  const language = groq
    ? value.modelId.endsWith('saudi')
      ? 'ar-SA'
      : 'en'
    : (value.language ?? '');
  return (
    <div className={defaultCard}>
      <SelectField
        label={label}
        description={description}
        value={chosen}
        options={options}
        disabled={busy}
        onValueChange={(id) => {
          if (id === chosen) return;
          if (!audio || !id) return select(id);
          const preferred = preferredModels
            .map((model) => choiceOf(id, model))
            .find((key) => choices.some((item) => item.value === key));
          const key = preferred ?? choices.find((item) => item.value.startsWith(`${id}:`))?.value;
          if (key) select(key);
        }}
      />
      {!choices.length && (
        <p className="text-xs text-muted">Connect a compatible account under Providers.</p>
      )}
      {list?.stale && (
        <p role="status" className="text-xs text-bad">
          The provider did not answer the last request.
        </p>
      )}
      {chat && allowed.length > 0 && (
        <SelectField
          label="Reasoning effort"
          value={value.reasoningEffort}
          options={allowed}
          disabled={busy}
          onValueChange={(reasoningEffort) => change(role, { reasoningEffort })}
        />
      )}
      {audio &&
        provider &&
        (!groq || role === 'audio') &&
        (models.length > 1 || !models.some((item) => item.value === current)) && (
          <SelectField
            label={role === 'audio' ? 'Transcription model' : 'Speech model'}
            disabled={busy}
            options={models}
            placeholder={`${value.modelId} (unavailable)`}
            value={current}
            onValueChange={select}
          />
        )}
      {role === 'speech' && provider && (
        <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
          {provider.kind !== 'openrouter' && !value.modelId.startsWith('tts-1') && (
            <SelectField
              label="Spoken language"
              disabled={busy}
              value={language}
              options={languageOptions(languages, !groq)}
              onValueChange={(next) => {
                if (groq) {
                  const model = models.find((item) =>
                    item.value.endsWith(next === 'en' ? 'english' : 'saudi'),
                  );
                  if (model) select(model.value);
                } else change(role, { language: next || undefined });
              }}
            />
          )}
          <SelectField
            label="Voice"
            disabled={busy || !voices.length}
            value={value.voiceName ?? ''}
            placeholder="Unavailable voice"
            options={[{ value: '', label: 'Provider default' }, ...voices]}
            onValueChange={(voiceName) => change(role, { voiceName: voiceName || undefined })}
          />
        </div>
      )}
    </div>
  );
}
