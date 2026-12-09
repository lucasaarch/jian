import { queryOptions, useQueries } from '@tanstack/react-query';
import { keys } from '../../hooks/threadKeys';
import { getPluginPage } from '../../platform/pluginsApi';
import {
  type PullRequestSection,
  type PullRequestSectionSelection,
  pullRequestSections,
} from './pullRequestFilters';

export function pullRequestSectionQuery(
  url: string,
  accountIds: string,
  section: PullRequestSection,
) {
  return queryOptions({
    queryKey: [...keys.plugins(url), 'page', 'github', 'pull-requests', accountIds, section],
    queryFn: () => getPluginPage(url, 'github', 'pull-requests', { sections: section }),
    staleTime: 60_000,
  });
}

// The rail keeps each visible section warm while the desktop session is open. On re-entry the
// sidebar can show the last successful result immediately and refresh stale data in the background.
export function usePreparePullRequestInbox(
  url: string,
  accountIds: string,
  selected: PullRequestSectionSelection,
) {
  useQueries({
    queries: accountIds
      ? pullRequestSections
          .filter(({ id }) => selected[id])
          .map(({ id }) => pullRequestSectionQuery(url, accountIds, id))
      : [],
    combine: ignoreResults,
  });
}

const ignoreResults = () => null;
