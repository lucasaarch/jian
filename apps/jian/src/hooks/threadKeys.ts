/** Where the panel keeps what it read. What a resync reads again is all under `threads`. */
export const keys = {
  threads: (url: string) => ['gateway', url, 'threads'] as const,
  thread: (url: string, id: string) => ['gateway', url, 'threads', id] as const,
  subagents: (url: string, id: string) => ['gateway', url, 'threads', id, 'subagents'] as const,
  activity: (url: string) => ['gateway', url, 'threads', 'activity'] as const,
  context: (url: string, id: string, agentId: string) =>
    ['gateway', url, 'threads', id, 'context', agentId] as const,
  home: (url: string, agentId: string) => ['gateway', url, 'agents', agentId, 'home'] as const,
  artifacts: (url: string) => ['gateway', url, 'artifacts'] as const,
  artifact: (url: string, id: string, version: number | null) =>
    ['gateway', url, 'artifacts', id, version ?? 'latest'] as const,
  file: (url: string, threadId: string, id: string) =>
    ['gateway', url, 'files', threadId, id] as const,
  memories: (url: string, agentId: string) =>
    ['gateway', url, 'agents', agentId, 'memories'] as const,
  schedules: (url: string, agentId: string) =>
    ['gateway', url, 'agents', agentId, 'schedules'] as const,
  skills: (url: string) => ['gateway', url, 'skills'] as const,
  mcp: (url: string) => ['gateway', url, 'mcp'] as const,
  plugins: (url: string) => ['gateway', url, 'plugins'] as const,
  marketplaces: (url: string) => ['gateway', url, 'plugin-marketplaces'] as const,
  marketplacePreview: (url: string, id: string, name: string) =>
    ['gateway', url, 'plugin-marketplaces', id, 'plugins', name] as const,
  pluginInstalls: (url: string) => ['gateway', url, 'plugin-installs'] as const,
  pluginInstall: (url: string, id: string) => ['gateway', url, 'plugin-installs', id] as const,
  agentPluginSkills: (url: string, id: string) =>
    ['gateway', url, 'skills', 'agent', id, 'plugins'] as const,
  machines: (url: string) => ['gateway', url, 'machines'] as const,
  devices: (url: string) => ['gateway', url, 'devices'] as const,
  models: (url: string) => ['gateway', url, 'models'] as const,
  // Under the models': which account an agent answers through changes as they do.
  model: (url: string, agentId: string) => ['gateway', url, 'models', agentId] as const,
};

/** What went wrong, as it is said: the app's own commands fail with no more than that. */
export const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : typeof error === 'string' && error
      ? error
      : 'Something went wrong. Try again.';
