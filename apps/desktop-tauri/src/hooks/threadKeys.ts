/** Where the panel keeps what it read. What a resync reads again is all under `threads`. */
export const keys = {
  threads: (url: string) => ['gateway', url, 'threads'] as const,
  thread: (url: string, id: string) => ['gateway', url, 'threads', id] as const,
  subagents: (url: string, id: string) => ['gateway', url, 'threads', id, 'subagents'] as const,
  activity: (url: string) => ['gateway', url, 'threads', 'activity'] as const,
  context: (url: string, id: string, agentId: string) =>
    ['gateway', url, 'threads', id, 'context', agentId] as const,
  objective: (url: string, id: string, agentId: string) =>
    ['gateway', url, 'threads', id, 'objective', agentId] as const,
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
  machines: (url: string) => ['gateway', url, 'machines'] as const,
  me: (url: string) => ['gateway', url, 'me'] as const,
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
