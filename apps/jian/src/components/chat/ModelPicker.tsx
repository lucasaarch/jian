import type { AccountModels, AgentModelView } from '@jian/protocol';
import { Server } from 'lucide-react';
import { modelChoices } from '../../lib/models';
import { providerChoices } from '../creation/providerCatalog';
import { Picker, type PickerOption } from '../Picker';
import { hasLogo, ProviderLogo } from '../ProviderLogo';

const nameOf = (provider: string) =>
  providerChoices.find(({ id }) => id === provider)?.name ?? provider;

function Mark({ provider }: { provider: string | null }) {
  return (
    <span className="grid size-4 shrink-0 place-items-center">
      {provider && hasLogo(provider) ? (
        <ProviderLogo kind={provider} size={16} />
      ) : (
        <Server size={15} strokeWidth={1.6} className="text-muted" aria-hidden="true" />
      )}
    </span>
  );
}

/** The model an agent answers with, out of what the accounts in use offer. */
export function ModelPicker({
  accounts,
  failed,
  chosen,
  onChoose,
}: {
  /** Absent until they are known. */
  accounts: AccountModels[] | undefined;
  /** They could not be read. */
  failed: boolean;
  chosen: AgentModelView | undefined;
  onChoose: (model: { accountId: string; model: string }) => void;
}) {
  const choices = new Map(
    modelChoices(accounts ?? [], chosen).map((choice) => [
      `${choice.accountId}:${choice.model}`,
      choice,
    ]),
  );
  const options = [...choices].map(
    ([value, { name, provider, gone }]): PickerOption => ({
      value,
      label: name,
      icon: <Mark provider={provider} />,
      // Accounts that are not known yet say nothing about what they offer.
      detail: gone && accounts ? 'No longer offered' : undefined,
      keywords: provider ? nameOf(provider) : undefined,
    }),
  );

  return (
    <Picker
      label="Model"
      searchLabel="Search models"
      emptyText="No model matches."
      options={options}
      value={chosen ? `${chosen.accountId}:${chosen.model}` : ''}
      onChange={(value) => {
        const choice = choices.get(value);
        if (choice) onChoose(choice);
      }}
      placeholder={accounts || failed ? 'No model available' : 'Loading models…'}
      notice={
        failed ? (
          <p className="text-bad">The models could not be loaded.</p>
        ) : !accounts ? (
          <p className="text-muted">Loading models…</p>
        ) : null
      }
    />
  );
}
