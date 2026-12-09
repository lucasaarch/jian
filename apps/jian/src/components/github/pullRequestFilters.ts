export const pullRequestSections = [
  { id: 'recent', label: 'Recent', enabled: false },
  { id: 'authored', label: 'Created by me', enabled: true },
  { id: 'my-review', label: 'Needs my review', enabled: true },
  { id: 'team-review', label: 'Team review requested', enabled: true },
  { id: 'merged', label: 'Recently merged', enabled: false },
] as const;

export type PullRequestSection = (typeof pullRequestSections)[number]['id'];
export type PullRequestLayout = 'compact' | 'detailed';
export type PullRequestSectionSelection = Record<PullRequestSection, boolean>;

export const defaultPullRequestSections: PullRequestSectionSelection = Object.fromEntries(
  pullRequestSections.map(({ id, enabled }) => [id, enabled]),
) as PullRequestSectionSelection;
