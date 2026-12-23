'use client';

import { useState } from 'react';
import type { SectionActions } from '../../components/props';
import {
  type DecisionUse,
  decisionSwitched,
  decisionUses,
} from '../../components/providers/decision-uses';
import { useServiceKey } from '../../components/providers/use-service-key';
import { SettingsGroup, Toggle } from '../../kit';
import type { DecisionsStatus } from '../../lib/api/types';
import { type ServiceChange, ServiceRow } from './service-key-card';

/**
 * The services the whole installation reaches through a key of its own, a line each: searching
 * the web through Tavily, and quick second opinions from Jev — with, once Jev answers, which
 * judgements it makes in place of the fixed rules.
 */
export function ServicesCards({ api, mutate, busy }: SectionActions) {
  const search = useServiceKey(api.webSearch, mutate);
  const status = (provider: 'tavily' | 'brave') =>
    search.status && {
      ...search.status,
      configured:
        search.status.connected?.includes(provider) ??
        (search.status.configured && search.status.provider === provider),
      updatedAt: search.status.provider === provider ? search.status.updatedAt : undefined,
    };
  const jev = useServiceKey(api.decisions, mutate);

  return (
    <>
      <SettingsGroup title="Search">
        <ServiceRow
          service={{
            kind: 'tavily',
            vendor: 'Tavily',
            source: 'tavily.com',
            description: 'Search the web and news with Tavily.',
            removal: 'Search switches to another connected service if available.',
            save: api.setWebSearch,
            remove: api.removeWebSearch,
          }}
          status={status('tavily')}
          change={search.change}
          busy={busy}
        />
        <ServiceRow
          service={{
            kind: 'brave',
            vendor: 'Brave Search',
            source: 'brave.com/search/api',
            description: 'Search the web and news with Brave Search.',
            removal: 'Search switches to another connected service if available.',
            save: api.setBraveSearch,
            remove: () => api.removeWebSearch('brave'),
          }}
          status={status('brave')}
          change={search.change}
          busy={busy}
        />
      </SettingsGroup>
      <SettingsGroup title="Intelligence">
        <ServiceRow
          service={{
            kind: 'typesafe',
            vendor: 'TypeSafe AI',
            source: 'typesafe.ai',
            description:
              'Jev gives agents a second opinion. TypeSafe AI receives each message, action or shortlist that Jev evaluates. Repeated questions use cached answers. Without a key, agents use fixed rules.',
            removal: 'The fixed rules decide again.',
            save: api.setDecisions,
            remove: api.removeDecisions,
          }}
          status={jev.status}
          change={jev.change}
          busy={busy}
        />
      </SettingsGroup>
      {jev.status?.configured && (
        <DecisionUses
          status={jev.status}
          change={jev.change}
          updateDecisions={api.updateDecisions}
        />
      )}
    </>
  );
}

/**
 * Each judgement, switched between Jev and the fixed rule. A switch moves the moment it is
 * pressed, while the gateway is told; refused, it goes back to what the gateway holds, and the
 * refusal is said.
 */
function DecisionUses({
  status,
  change,
  updateDecisions,
}: {
  status: DecisionsStatus;
  change: ServiceChange<DecisionsStatus>;
  updateDecisions: SectionActions['api']['updateDecisions'];
}) {
  // What was pressed and not yet answered, over what the gateway last said.
  const [pressed, setPressed] = useState<Partial<Record<DecisionUse, boolean>>>({});

  const flip = async (use: DecisionUse, title: string, on: boolean) => {
    setPressed((current) => ({ ...current, [use]: on }));
    await change(() => updateDecisions({ uses: { [use]: on } }), decisionSwitched(title, on));
    // Answered either way: what the gateway holds now is shown, the new value or the old one.
    setPressed(({ [use]: _settled, ...rest }) => rest);
  };

  return (
    <SettingsGroup title="Decided by Jev" note="Off uses the fixed rule">
      {decisionUses.map(({ use, title, what }) => (
        <Toggle
          key={use}
          label={title}
          detail={what}
          checked={pressed[use] ?? status.uses[use]}
          onCheckedChange={(on) => void flip(use, title, on)}
        />
      ))}
    </SettingsGroup>
  );
}
