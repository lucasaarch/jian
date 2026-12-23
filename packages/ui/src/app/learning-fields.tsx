'use client';
import { usableProviders } from '../components/providers/catalog';
import { modelEntries } from '../components/sessions/model-entries';
import { ModelMenu } from '../components/sessions/model-menu';
import { surfaceCard, TextField } from '../kit';
import type { RequestBody } from '../lib/api';
import { useModelCatalog } from '../lib/query/agent';

type Settings = RequestBody<'setLearningSettings'>;
export function LearningFields({
  value,
  change,
}: {
  value: Settings;
  change: (next: Settings) => void;
}) {
  const catalog = useModelCatalog();
  const model = value.model ?? undefined;
  return (
    <section className="grid gap-3" aria-label="Learning">
      <h3 className="text-sm font-medium text-ink">Learning</h3>
      <div className={`${surfaceCard} grid gap-4 p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm">Review model</span>
          <ModelMenu
            label="Learning model"
            align="end"
            models={modelEntries('conversation', catalog, usableProviders(catalog), model)}
            value={model}
            off={{
              label: 'Conversation default',
              chosen: !model,
              choose: () => change({ ...value, model: null }),
            }}
            onChange={(next) => change({ ...value, model: next })}
          />
        </div>
        <TextField
          label="Daily token budget"
          type="number"
          min={1}
          max={1000000000}
          step={1}
          placeholder="No daily limit"
          hint="Once the budget is reached, pending reviews resume the next day (UTC)."
          value={value.dailyTokens ?? ''}
          onChange={(event) =>
            change({
              ...value,
              dailyTokens: event.target.value === '' ? null : Number(event.target.value),
            })
          }
        />
      </div>
    </section>
  );
}
