import type { GetGatewayDefaultsResponse } from '@jian/protocol';
import { useQueries, useQuery } from '@tanstack/react-query';
import { type ReactNode, useId } from 'react';
import type { ProviderAccount } from '../../lib/providers/catalog';
import { conversationModelKey } from '../../queries/chat-models';
import { imageModelsQuery } from '../../queries/llm';
import { providersQuery } from '../../queries/providers';
import { ProviderMark } from '../providers/ProviderMark';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Select, type SelectOption } from '../ui/Select';
import { DefaultFieldLabel } from './DefaultFieldLabel';

type ImageSelection = NonNullable<GetGatewayDefaultsResponse['imageGenerationModel']>;
type ImageAccount = ProviderAccount & { provider: ImageSelection['provider'] };

function isImageAccount(account: ProviderAccount): account is ImageAccount {
  const { provider, active, mode } = account;
  return (
    active &&
    mode === 'api' &&
    (provider === 'openai' ||
      provider === 'google' ||
      provider === 'xai' ||
      provider === 'openrouter' ||
      provider === 'replicate')
  );
}

export function ImageGenerationDefault({
  gatewayId,
  selection,
  disabled,
  loading: loadingDefaults = false,
  action,
  onChange,
}: {
  gatewayId: string;
  selection: ImageSelection | null;
  disabled: boolean;
  loading?: boolean;
  action?: ReactNode;
  onChange: (value: ImageSelection | null) => void;
}) {
  const id = useId();
  const accounts = useQuery(providersQuery(gatewayId));
  const available = (accounts.data ?? []).filter(isImageAccount);
  const catalogs = useQueries({
    queries: available.map(({ id: accountId, provider }) =>
      imageModelsQuery(gatewayId, { provider, accountId }),
    ),
  });
  const models = available.flatMap(({ id: accountId, label: accountLabel, provider }, index) =>
    (catalogs[index]?.data ?? []).map((model) => ({ ...model, accountId, accountLabel, provider })),
  );
  const chosen = selection ? conversationModelKey(selection.accountId, selection.modelId) : '';
  const loading =
    loadingDefaults || accounts.isPending || catalogs.some((catalog) => catalog.isPending);
  const failed = catalogs.filter((catalog) => catalog.isError);
  const options: SelectOption[] = [
    { value: '', label: 'Off' },
    ...models.map(({ id: modelId, label, accountLabel, provider, accountId }) => ({
      value: conversationModelKey(accountId, modelId),
      label,
      detail: accountLabel,
      icon: <ProviderMark kind={provider} size={16} />,
      keywords: provider,
    })),
  ];
  if (selection && !options.some(({ value }) => value === chosen)) {
    options.push({
      value: chosen,
      label: loading ? selection.modelId : `${selection.modelId} (unavailable)`,
      icon: <ProviderMark kind={selection.provider} size={16} />,
    });
  }

  return (
    <Card className="grid gap-2">
      <DefaultFieldLabel fieldId={id} action={action}>
        Image generation
      </DefaultFieldLabel>
      <p className="text-sm text-muted">
        Choose the model and API account agents use to generate images.
      </p>
      <Select
        id={id}
        label="Image generation"
        look="field"
        options={options}
        value={chosen}
        searchLabel="Search image models"
        loading={loading}
        disabled={disabled || accounts.isError}
        onChange={(value) => {
          if (value === chosen) return;
          if (!value) return onChange(null);
          const model = models.find(
            ({ accountId, id }) => conversationModelKey(accountId, id) === value,
          );
          if (model)
            onChange({ provider: model.provider, accountId: model.accountId, modelId: model.id });
        }}
      />
      {accounts.isError || failed.length ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
          <p>{accounts.error?.message ?? 'Some image models could not be loaded.'}</p>
          <Button
            type="button"
            size="field"
            variant="ghost"
            onClick={() => {
              if (accounts.isError) void accounts.refetch();
              for (const catalog of failed) void catalog.refetch();
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {!loading && !accounts.isError && !available.length ? (
        <p className="text-xs text-muted">
          Connect an API account in Providers to enable image generation.
        </p>
      ) : null}
    </Card>
  );
}
