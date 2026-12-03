import type { AccountModels, AgentModelView } from '@jian/protocol';

export interface ModelChoice {
  accountId: string;
  model: string;
  name: string;
  /** The vendor; unknown for a model that no account in use offers. */
  provider: string | null;
  /** The agent still names it, but no account in use offers it. */
  gone: boolean;
}

const isChosen = (chosen: AgentModelView | undefined, accountId: string, model: string) =>
  chosen?.accountId === accountId && chosen.model === model;

/** The models an agent may answer with. One its vendor is retiring is only there while chosen. */
export function modelChoices(
  accounts: AccountModels[],
  chosen: AgentModelView | undefined,
): ModelChoice[] {
  const choices = accounts.flatMap(({ accountId, provider, models }) =>
    models
      .filter(({ id, lifecycle }) => lifecycle !== 'deprecated' || isChosen(chosen, accountId, id))
      .map(({ id, name }) => ({ accountId, provider, model: id, name: name ?? id, gone: false })),
  );
  if (!chosen?.accountId || !chosen.model) return choices;
  const { accountId, model } = chosen;
  if (choices.some((choice) => isChosen(chosen, choice.accountId, choice.model))) return choices;
  return [...choices, { accountId, model, name: model, provider: null, gone: true }];
}

/**
 * The model an agent starts with, as there is always one: the newest Opus, then GPT-6 Astra, then
 * the first offered. Vendors list their newest first.
 */
export function preferredModel(accounts: AccountModels[]): ModelChoice | undefined {
  const choices = modelChoices(accounts, undefined);
  return (
    choices.find(({ provider, model }) => provider === 'anthropic' && /opus/i.test(model)) ??
    choices.find(({ model }) => /gpt-?6(\.\d+)?[-_. ]?astra/i.test(model)) ??
    choices[0]
  );
}
