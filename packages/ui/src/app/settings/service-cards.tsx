import type { SectionActions } from '../../components/props';
import { useServiceKey } from '../../components/providers/use-service-key';
import { SectionHeading } from '../../kit';
import { ServiceRow } from './service-key-card';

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
      accounts: (search.status.accounts ?? []).filter((account) => account.provider === provider),
      configured:
        (search.status.accounts ?? []).some((account) => account.provider === provider) ||
        (search.status.connected?.includes(provider) ??
          (search.status.configured && search.status.provider === provider)),
      updatedAt: search.status.accounts?.find(
        (account) => account.provider === provider && account.active,
      )?.updatedAt,
    };
  const jev = useServiceKey(api.decisions, mutate);

  return (
    <>
      <section className="grid min-w-0 grid-cols-1 gap-2" aria-label="Search">
        <SectionHeading title="Search" />
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          <ServiceRow
            service={{
              kind: 'tavily',
              vendor: 'Tavily',
              source: 'tavily.com',
              description: 'Search the web and news with Tavily.',
              provider: 'tavily',
              load: api.webSearch,
              add: (name, key) => api.addServiceProviderAccount('tavily', name, key),
              removeAccount: api.removeServiceProviderAccount,
              activateAccount: api.activateServiceProviderAccount,
              renameAccount: api.renameServiceProviderAccount,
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
              provider: 'brave',
              load: api.webSearch,
              add: (name, key) => api.addServiceProviderAccount('brave', name, key),
              removeAccount: api.removeServiceProviderAccount,
              activateAccount: api.activateServiceProviderAccount,
              renameAccount: api.renameServiceProviderAccount,
            }}
            status={status('brave')}
            change={search.change}
            busy={busy}
          />
        </div>
      </section>
      <section className="grid min-w-0 grid-cols-1 gap-2" aria-label="Intelligence">
        <SectionHeading title="Intelligence" />
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          <ServiceRow
            service={{
              kind: 'typesafe',
              vendor: 'TypeSafe AI',
              source: 'typesafe.ai',
              description:
                'Jev gives agents a second opinion. TypeSafe AI receives each message, action or shortlist that Jev evaluates. Repeated questions use cached answers. Without a key, agents use fixed rules.',
              provider: 'typesafe',
              load: api.decisions,
              add: (name, key) => api.addServiceProviderAccount('typesafe', name, key),
              removeAccount: api.removeServiceProviderAccount,
              activateAccount: api.activateServiceProviderAccount,
              renameAccount: api.renameServiceProviderAccount,
            }}
            status={jev.status}
            change={jev.change}
            busy={busy}
          />
        </div>
      </section>
    </>
  );
}
