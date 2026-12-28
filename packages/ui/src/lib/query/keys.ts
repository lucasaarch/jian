/**
 * Every cache key the panel uses. Anything about one profile lives under `['profile', id]`, so
 * a refresh of that profile is one invalidation and never reaches another profile's data.
 * Installation-wide resources — the profiles themselves, providers, model defaults, groups —
 * sit at the root.
 */
export const keys = {
  profiles: ['profiles'] as const,
  providers: ['providers'] as const,
  // Under providers, so whatever reads the providers again reads the accounts with them.
  providerAccounts: ['providers', 'accounts'] as const,
  providerModels: (providerId: string) => ['provider-models', providerId] as const,
  agentDefaults: (id: string) => ['profile', id, 'defaults'] as const,
  modelDefaults: ['model-defaults'] as const,
  subscriptionUsage: ['subscription-usage'] as const,
  sshKeys: ['ssh-keys'] as const,
  devices: ['devices'] as const,
  groups: ['groups'] as const,
  xIntegration: ['integrations', 'x'] as const,
  githubIntegration: ['integrations', 'github'] as const,
  githubRepositories: ['integrations', 'github', 'repositories'] as const,
  githubPulls: (filter: string, repository: string, q: string) =>
    ['integrations', 'github', 'pulls', filter, repository, q] as const,
  githubReviews: ['integrations', 'github', 'reviews'] as const,
  githubLink: (url: string) => ['integrations', 'github', 'links', url] as const,
  githubItem: (kind: 'pull' | 'issue', owner: string, repo: string, number: number) =>
    ['integrations', 'github', kind, owner.toLowerCase(), repo.toLowerCase(), number] as const,
  remoteMachines: ['remote-machines'] as const,
  mcpServers: ['mcp-servers'] as const,
  releases: ['releases'] as const,
  repository: ['repository'] as const,
  updates: ['updates'] as const,
  gateway: ['gateway'] as const,
  settings: ['settings'] as const,

  profile: (profileId: string) => ['profile', profileId] as const,
  learningThread: (profileId: string) => ['profile', profileId, 'learning-thread'] as const,
  // Do not restore the old, unfiltered conversation list from disk.
  sessions: (profileId: string) => ['profile', profileId, 'thread-list'] as const,
  projects: (profileId: string) => ['profile', profileId, 'projects'] as const,
  channels: (profileId: string) => ['profile', profileId, 'channels'] as const,
  contacts: (profileId: string) => ['profile', profileId, 'contacts'] as const,
  skills: (profileId: string) => ['profile', profileId, 'skills'] as const,
  builtinSkills: (profileId: string) => ['profile', profileId, 'built-in-skills'] as const,
  memories: (profileId: string) => ['profile', profileId, 'memories'] as const,
  activities: (profileId: string) => ['profile', profileId, 'activities'] as const,
  /** Every conversation's context at once, which a turn anywhere in the profile makes stale. */
  contexts: (profileId: string) => ['profile', profileId, 'context'] as const,
  sessionContext: (profileId: string, sessionId: string) =>
    ['profile', profileId, 'context', sessionId] as const,
  sessionTimeline: (profileId: string, sessionId: string) =>
    ['profile', profileId, 'timeline', sessionId] as const,
  sessionPulls: (profileId: string, sessionId?: string) =>
    ['profile', profileId, 'pulls', ...(sessionId ? [sessionId] : [])] as const,
  sessionProcesses: (profileId: string, sessionId?: string) =>
    ['profile', profileId, 'processes', ...(sessionId ? [sessionId] : [])] as const,
  sessionForwards: (profileId: string, sessionId?: string) =>
    ['profile', profileId, 'forwards', ...(sessionId ? [sessionId] : [])] as const,
  sessionWorktrees: (profileId: string, sessionId?: string) =>
    ['profile', profileId, 'worktrees', ...(sessionId ? [sessionId] : [])] as const,
  sessionChanges: (
    profileId: string,
    sessionId: string,
    path?: string,
    worktree?: string,
    folder?: string,
    allowLarge = false,
  ) =>
    [
      'profile',
      profileId,
      'changes',
      sessionId,
      ...(worktree ? [{ worktree }] : []),
      ...(folder ? [{ folder }] : []),
      ...(path ? [path] : []),
      ...(path && allowLarge ? ['allow-large'] : []),
    ] as const,
  /** The listing alone, or with a root and a path one file of it; the listing's key heads both. */
  sessionFiles: (profileId: string, sessionId: string, root?: string, path?: string) =>
    [
      'profile',
      profileId,
      'files',
      sessionId,
      ...(root !== undefined && path !== undefined ? [root, path] : []),
    ] as const,
  /** The list alone, or with an Artifact and a version that version; the list's key heads both. */
  sessionArtifacts: (profileId: string, sessionId: string, artifactId?: string, version?: number) =>
    [
      'profile',
      profileId,
      'artifacts',
      sessionId,
      ...(artifactId !== undefined && version !== undefined ? [artifactId, version] : []),
    ] as const,
  /**
   * Every Artifact of the agent, as its page lists them: with a filter that reading of them,
   * with none the head of every reading. Apart from `artifacts`, which one conversation's go by.
   */
  profileArtifacts: (profileId: string, filter?: Record<string, string | undefined>) =>
    ['profile', profileId, 'all-artifacts', ...(filter ? [filter] : [])] as const,
  /** The folders that page keeps them in. */
  artifactFolders: (profileId: string) => ['profile', profileId, 'artifact-folders'] as const,
  schedules: (profileId: string) => ['profile', profileId, 'schedules'] as const,
  scheduleHistory: (profileId: string, scheduleId: string) =>
    ['profile', profileId, 'schedules', scheduleId, 'history'] as const,
  media: (profileId: string, mediaId: string) => ['profile', profileId, 'media', mediaId] as const,
  channelConnection: (profileId: string, channelId: string) =>
    ['profile', profileId, 'channels', channelId, 'connection'] as const,
  channelQr: (profileId: string, channelId: string) =>
    ['profile', profileId, 'channels', channelId, 'qr'] as const,
  codexLogin: ['providers', 'openai', 'oauth'] as const,
};
