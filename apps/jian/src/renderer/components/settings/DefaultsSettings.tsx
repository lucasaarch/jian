import type { GetGatewayDefaultsResponse } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import { webSearchProviderChoices } from '../../lib/providers/catalog';
import { conversationModelKey, useConversationModels } from '../../queries/chat-models';
import {
  gatewayDefaultsQuery,
  updateGatewayDefaultsMutation,
} from '../../queries/gateway-defaults';
import { webSearchStatusQuery } from '../../queries/web-search';
import { ProviderMark } from '../providers/ProviderMark';
import { SearchProviderMark } from '../providers/SearchProviderMark';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Select, type SelectOption } from '../ui/Select';
import { AudioDefault } from './AudioDefault';
import { DefaultFieldLabel } from './DefaultFieldLabel';
import { GatewaySettingsPage } from './GatewaySettingsPage';
import { ImageGenerationDefault } from './ImageGenerationDefault';
import { LiveVoiceDefault } from './LiveVoiceDefault';
import { SpeechDefault } from './SpeechDefault';

export function DefaultsSettings({ gateways }: { gateways: readonly GatewayConnection[] }) {
  return (
    <GatewaySettingsPage
      title="Defaults"
      intro="Choose the services this gateway uses for conversations, web search, images, and audio."
      gateways={gateways}
    >
      {({ id }) => <GatewayDefaultsForm gatewayId={id} />}
    </GatewaySettingsPage>
  );
}

function GatewayDefaultsForm({ gatewayId }: { gatewayId: string }) {
  const client = useQueryClient();
  const defaults = useQuery(gatewayDefaultsQuery(gatewayId));
  const update = useMutation(updateGatewayDefaultsMutation(client, gatewayId));
  const pending = defaults.isPending || update.isPending;
  return (
    <div className="grid grid-cols-1 gap-4" aria-busy={pending}>
      <DefaultFields
        gatewayId={gatewayId}
        values={defaults.data}
        loading={defaults.isPending}
        disabled={pending || defaults.isError}
        onChange={update.mutate}
      />
      {defaults.isError ? (
        <RetrySetting error={defaults.error.message} retry={() => void defaults.refetch()} />
      ) : null}
      {update.error ? (
        <p role="alert" className="text-sm text-bad">
          {update.error.message}
        </p>
      ) : null}
    </div>
  );
}

export function DefaultFields({
  gatewayId,
  values,
  loading = false,
  disabled,
  onChange,
  wrap = (_key, _label, render) => render(),
}: {
  gatewayId: string;
  values?: GetGatewayDefaultsResponse;
  loading?: boolean;
  disabled: boolean;
  onChange: (changes: Partial<GetGatewayDefaultsResponse>) => void;
  wrap?: (
    key: keyof GetGatewayDefaultsResponse,
    label: string,
    render: (action?: ReactNode) => ReactNode,
  ) => ReactNode;
}) {
  const models = useConversationModels(gatewayId);
  const search = useQuery(webSearchStatusQuery(gatewayId));
  const modelField = useId();
  const searchField = useId();
  const modelOptions: SelectOption[] = [
    { value: '', label: 'No default' },
    ...models.data.map(({ key, label, accountLabel, provider }) => ({
      value: key,
      label,
      detail: accountLabel,
      icon: <ProviderMark kind={provider} size={16} />,
      keywords: provider,
    })),
  ];
  const searchOptions: SelectOption[] = [
    { value: '', label: 'Automatic' },
    ...webSearchProviderChoices
      .filter(({ value }) => search.data?.providers.includes(value))
      .map((option) => ({
        ...option,
        icon: <SearchProviderMark provider={option.value} size={16} />,
      })),
  ];
  const savedModel = values?.conversationModel;
  const savedModelKey = savedModel
    ? conversationModelKey(savedModel.accountId, savedModel.modelId)
    : '';
  const savedSearch = values?.webSearchProvider ?? '';
  if (savedModel && !modelOptions.some(({ value }) => value === savedModelKey)) {
    modelOptions.push({
      value: savedModelKey,
      icon: <ProviderMark kind={savedModel.provider} size={16} />,
      label: models.isLoadingCatalogs ? savedModel.modelId : `${savedModel.modelId} (unavailable)`,
    });
  }
  if (savedSearch && !searchOptions.some(({ value }) => value === savedSearch)) {
    const label = webSearchProviderChoices.find(({ value }) => value === savedSearch)?.label;
    searchOptions.push({
      value: savedSearch,
      icon: <SearchProviderMark provider={savedSearch} size={16} />,
      label: search.isPending ? (label ?? savedSearch) : `${label ?? savedSearch} (disconnected)`,
    });
  }

  return (
    <div className="grid grid-cols-1 gap-4">
      {wrap('conversationModel', 'Conversation model', (action) => (
        <Card className="grid gap-2">
          <DefaultFieldLabel fieldId={modelField} action={action}>
            Conversation model
          </DefaultFieldLabel>
          <p className="text-sm text-muted">
            Used for new conversations unless a model is chosen explicitly.
          </p>
          <Select
            id={modelField}
            label="Conversation model"
            look="field"
            options={modelOptions}
            value={savedModelKey}
            searchLabel="Search models"
            loading={loading || models.isPending}
            disabled={disabled}
            onChange={(value) => {
              const model = models.data.find(({ key }) => key === value);
              if (value === savedModelKey || (value && !model)) return;
              onChange({
                conversationModel: model
                  ? { provider: model.provider, accountId: model.accountId, modelId: model.modelId }
                  : null,
              });
            }}
          />
          {models.error ? (
            <RetrySetting error={models.error.message} retry={() => void models.refetch()} />
          ) : null}
          {!models.isPending && !models.error && !models.data.length ? (
            <p className="text-xs text-muted">Connect an AI provider to choose a model.</p>
          ) : null}
        </Card>
      ))}
      <section aria-label="AI tools" className="grid grid-cols-1 gap-4">
        <h2 className="text-xs font-medium text-muted">AI tools</h2>
        {wrap('webSearchProvider', 'Web search provider', (action) => (
          <Card className="grid gap-2">
            <DefaultFieldLabel fieldId={searchField} action={action}>
              Web search provider
            </DefaultFieldLabel>
            <p className="text-sm text-muted">
              Automatic uses the first available connection. A selected provider is used
              exclusively.
            </p>
            <Select
              id={searchField}
              label="Web search provider"
              look="field"
              options={searchOptions}
              value={savedSearch}
              loading={loading || search.isPending}
              disabled={disabled}
              onChange={(value) => {
                if (value === savedSearch) return;
                const provider = webSearchProviderChoices.find(
                  (option) => option.value === value,
                )?.value;
                if (!value || (provider && search.data?.providers.includes(provider))) {
                  onChange({ webSearchProvider: provider ?? null });
                }
              }}
            />
            {search.isError ? (
              <RetrySetting error={search.error.message} retry={() => void search.refetch()} />
            ) : null}
            {!search.isPending && !search.isError && !search.data?.providers.length ? (
              <p className="text-xs text-muted">Connect Tavily or Brave Search in Providers.</p>
            ) : null}
          </Card>
        ))}
        {wrap('imageGenerationModel', 'Image generation', (action) => (
          <ImageGenerationDefault
            action={action}
            gatewayId={gatewayId}
            selection={values?.imageGenerationModel ?? null}
            loading={loading}
            disabled={disabled}
            onChange={(imageGenerationModel) => onChange({ imageGenerationModel })}
          />
        ))}
        {wrap('audioAccountId', 'Transcription account', (action) => (
          <AudioDefault
            action={action}
            gatewayId={gatewayId}
            selected={values?.audioAccountId ?? null}
            loading={loading}
            disabled={disabled}
            onChange={(audioAccountId) => onChange({ audioAccountId })}
          />
        ))}
        {wrap('speech', 'Voice replies', (action) => (
          <SpeechDefault
            action={action}
            gatewayId={gatewayId}
            selection={values?.speech ?? null}
            loading={loading}
            disabled={disabled}
            onChange={(speech) => onChange({ speech })}
          />
        ))}
        {wrap('liveVoice', 'Live calls', (action) => (
          <LiveVoiceDefault
            action={action}
            gatewayId={gatewayId}
            selection={values?.liveVoice ?? null}
            loading={loading}
            disabled={disabled}
            onChange={(liveVoice) => onChange({ liveVoice })}
          />
        ))}
      </section>
    </div>
  );
}

function RetrySetting({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
      <p>{error}</p>
      <Button type="button" size="field" variant="ghost" onClick={retry}>
        Retry
      </Button>
    </div>
  );
}
