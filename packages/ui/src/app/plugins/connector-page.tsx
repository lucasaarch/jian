'use client';

import { useQuery } from '@tanstack/react-query';
import type { GithubIntegration } from '../../components/integrations/github-actions';
import { useGithubOutcome } from '../../components/integrations/github-outcome';
import { useXOutcome, type XIntegration } from '../../components/integrations/x-actions';
import {
  Action,
  BackLink,
  PageBody,
  SettingsGroup,
  SettingsRowsSkeleton,
  SkeletonRegion,
} from '../../kit';
import { pluginsPath } from '../../lib/navigation';
import { queries } from '../../lib/query/profile';
import { useNoInspector } from '../../lib/stores/screen';
import { useUsage } from '../../lib/usage';
import { useProfileId } from '../../lib/workspace';
import { useRouter, useSearchParams } from '../../platform/navigation';
import { AppConnector } from './connector-app';
import { GithubConnector } from './connector-github';
import { XConnector } from './connector-x';
import { type Connector, connectorsOf } from './connectors';

/** What a connector is underneath decides what its page holds. */
function ConnectorBody({
  connector,
  github,
  x,
  back,
}: {
  connector: Connector;
  github: GithubIntegration | undefined;
  x: XIntegration | undefined;
  back: () => void;
}) {
  const { source } = connector;
  if (source.kind === 'github')
    return github ? (
      <GithubConnector connector={connector} integration={github} back={back} />
    ) : null;
  if (source.kind === 'x')
    return x ? <XConnector connector={connector} integration={x} back={back} /> : null;
  if (source.kind === 'app')
    return <AppConnector connector={connector} app={source.app} back={back} />;
}

/**
 * One connector, on a page of its own under Plugins, in the conversation's place, as a skill
 * has: what it gives the agents, its accounts and its sign-in, beside what is known about it.
 * Everything that connects or changes it is in the page; only a removal asks in a dialog first.
 * GitHub and X return here after sign-in. The page opens from the selected Plugins tab.
 */
export function ConnectorPage({ id }: { id: string }) {
  useNoInspector();
  useUsage('connector_page');
  useGithubOutcome();
  useXOutcome();
  const github = useQuery(queries.githubIntegration());
  const x = useQuery(queries.xIntegration());
  const servers = useQuery(queries.mcpServers());
  const profileId = useProfileId();
  const router = useRouter();
  const from = useSearchParams().get('from') === 'connectors' ? 'connectors' : undefined;
  const plugins = profileId ? pluginsPath(profileId, from) : `/plugins/${encodeURIComponent(id)}`;
  const back = () => router.push(plugins);

  // Until GitHub, X and the saved servers have answered, what the connector is cannot be told.
  const ready = !github.isPending && !x.isPending && Boolean(servers.data);
  const connector = ready
    ? connectorsOf({ github: github.data, x: x.data, servers: servers.data ?? [] }).find(
        (item) => item.id === id,
      )
    : undefined;
  // A read that failed is not a connector that is missing. X is left out: a gateway that does
  // not have it answers with an error, which is how it says so.
  const failed = servers.isError ? servers : id === 'github' && github.isError ? github : undefined;

  return (
    <div className="flex h-full min-h-0">
      <PageBody {...(connector ? { labelledBy: 'connector-title' } : { label: 'Connector' })}>
        {connector ? (
          <ConnectorBody connector={connector} github={github.data} x={x.data} back={back} />
        ) : (
          <div className="grid grid-cols-1 gap-3">
            <BackLink onClick={back}>Plugins</BackLink>
            {failed ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-muted">
                {failed === github
                  ? 'GitHub could not be read.'
                  : 'The connectors could not be read.'}
                <Action tone="outline" size="small" onClick={() => void failed.refetch()}>
                  Try again
                </Action>
              </div>
            ) : !ready ? (
              <SkeletonRegion label="Loading connector…">
                <SettingsGroup>
                  <SettingsRowsSkeleton count={4} />
                </SettingsGroup>
              </SkeletonRegion>
            ) : (
              <p className="text-sm text-muted">
                No connector named <span className="text-ink">{id}</span>.
              </p>
            )}
          </div>
        )}
      </PageBody>
    </div>
  );
}
