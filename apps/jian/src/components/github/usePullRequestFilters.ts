import { useCallback, useState } from 'react';
import {
  defaultPullRequestSections,
  type PullRequestLayout,
  type PullRequestSection,
} from './pullRequestFilters';

/** Local preferences for the Pull Requests sidebar. */
export function usePullRequestFilters() {
  const [layout, setLayout] = useState<PullRequestLayout>('detailed');
  const [sections, setSections] = useState(defaultPullRequestSections);
  const toggleSection = useCallback(
    (section: PullRequestSection) =>
      setSections((current) => ({ ...current, [section]: !current[section] })),
    [],
  );

  return { layout, setLayout, sections, toggleSection };
}
