import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import { webSearchProviderChoices } from '../../lib/providers/catalog';
import { conversationModelKey, conversationModelsQuery } from '../../queries/chat-models';
import {
  gatewayDefaultsQuery,
  updateGatewayDefaultsMutation,
} from '../../queries/gateway-defaults';
import { webSearchStatusQuery } from '../../queries/web-search';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Select, type SelectOption } from '../ui/Select';
import { GatewaySettingsPage } from './GatewaySettingsPage';

export function DefaultsSettings({ gateways }: { gateways: readonly GatewayConnection[] }) {
  return (
    <GatewaySettingsPage
      title="Defaults"
      intro="Choose what this gateway uses for new conversations and web searches."
      gateways={gateways}
    >
      {({ id }) => <GatewayDefaultsForm gatewayId={id} />}
    </GatewaySettingsPage>
  );
}

function GatewayDefaultsForm({ gatewayId }: { gatewayId: string }) {
  const client = useQueryClient();
  const defaults = useQuery(gatewayDefaultsQuery(gatewayId));
  const models = useQuery(conversationModelsQuery(client, gatewayId));
  const search = useQuery(webSearchStatusQuery(gatewayId));
  const update = useMutation(updateGatewayDefaultsMutation(client, gatewayId));
  const modelField = useId();
  const searchField = useId();
  const modelOptions: SelectOption[] = [
    { value: '', label: 'No default' },
    ...(models.data ?? []).map(({ key, label, accountLabel }) => ({
      value: key,
      label,
      detail: accountLabel,
    })),
  ];
  const searchOptions: SelectOption[] = [
    { value: '', label: 'Automatic' },
    ...webSearchProviderChoices.filter(({ value }) => search.data?.providers.includes(value)),
  ];
  const savedModel = defaults.data?.conversationModel;
  const savedModelKey = savedModel
    ? conversationModelKey(savedModel.accountId, savedModel.modelId)
    : '';
  const savedSearch = defaults.data?.webSearchProvider ?? '';
  if (savedModel && !modelOptions.some(({ value }) => value === savedModelKey)) {
    modelOptions.push({
      value: savedModelKey,
      label: models.isPending ? savedModel.modelId : `${savedModel.modelId} (unavailable)`,
    });
  }
  if (savedSearch && !searchOptions.some(({ value }) => value === savedSearch)) {
    const label = webSearchProviderChoices.find(({ value }) => value === savedSearch)?.label;
    searchOptions.push({
      value: savedSearch,
      label: search.isPending ? (label ?? savedSearch) : `${label ?? savedSearch} (disconnected)`,
    });
  }

  const pending = defaults.isPending || update.isPending;
  return (
    <div className="grid grid-cols-1 gap-4" aria-busy={pending}>
      <Card className="grid gap-2">
        <label htmlFor={modelField} className="text-sm font-semibold">
          Conversation model
        </label>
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
          disabled={pending || defaults.isError || models.isPending}
          onChange={(value) => {
            const model = models.data?.find(({ key }) => key === value);
            if (value === savedModelKey || (value && !model)) return;
            update.mutate({
              conversationModel: model
                ? { provider: model.provider, accountId: model.accountId, modelId: model.modelId }
                : null,
            });
          }}
        />
        {models.isError ? (
          <RetrySetting error={models.error.message} retry={() => void models.refetch()} />
        ) : null}
        {!models.isPending && !models.isError && !models.data?.length ? (
          <p className="text-xs text-muted">Connect an AI provider to choose a model.</p>
        ) : null}
      </Card>
      <Card className="grid gap-2">
        <label htmlFor={searchField} className="text-sm font-semibold">
          Web search provider
        </label>
        <p className="text-sm text-muted">
          Automatic uses the first available connection. A selected provider is used exclusively.
        </p>
        <Select
          id={searchField}
          label="Web search provider"
          look="field"
          options={searchOptions}
          value={savedSearch}
          disabled={pending || defaults.isError || search.isPending}
          onChange={(value) => {
            if (value === savedSearch) return;
            const provider = webSearchProviderChoices.find(
              (option) => option.value === value,
            )?.value;
            if (!value || (provider && search.data?.providers.includes(provider))) {
              update.mutate({ webSearchProvider: provider ?? null });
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
