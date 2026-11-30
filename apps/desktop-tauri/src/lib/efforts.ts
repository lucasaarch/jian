import type { AccountModels, AgentModelView, ModelSummary } from '@jian/protocol';

const labels: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** The levels a model takes, weakest first. One this panel has no name for is not offered. */
export const effortsOf = (model: ModelSummary | undefined) =>
  (model?.reasoningEfforts ?? []).flatMap((value) => {
    const label = labels[value];
    return label ? [{ value, label }] : [];
  });

/** The level an agent answers at: the one chosen, or the low one the gateway begins with. */
export function effortInUse(model: ModelSummary | undefined, chosen: AgentModelView | undefined) {
  const efforts = effortsOf(model);
  return (
    efforts.find(({ value }) => value === chosen?.effort) ??
    efforts.find(({ value }) => value === 'low')
  );
}

export const modelOf = (
  accounts: AccountModels[] | undefined,
  choice: { accountId: string | null; model: string | null } | undefined,
) =>
  accounts
    ?.find(({ accountId }) => accountId === choice?.accountId)
    ?.models.find(({ id }) => id === choice?.model);

/** Another model at the effort and the speed of the one before, as far as it takes them. */
export function keepingPace(
  accounts: AccountModels[] | undefined,
  choice: { accountId: string; model: string },
  before: AgentModelView | undefined,
): AgentModelView {
  const model = modelOf(accounts, choice);
  const keeps = effortsOf(model).some(({ value }) => value === before?.effort);
  return {
    accountId: choice.accountId,
    model: choice.model,
    effort: keeps ? (before?.effort ?? null) : null,
    fast: Boolean(before?.fast && model?.fast),
    compactAt: before?.compactAt ?? null,
  };
}
