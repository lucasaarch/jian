'use client';

import { type QueryClient, QueryClientContext } from '@tanstack/react-query';
import { type ComponentProps, useCallback, useContext } from 'react';
import type { GatewayApi } from '../../lib/api';
import { newChatPath } from '../../lib/navigation';
import { keys } from '../../lib/query/keys';
import { useRouter } from '../../platform/navigation';
import { Composer } from './composer';
import type { HistorySnapshot } from './kept-history';
import { useSessionModel } from './model-picker';

type Settings = Parameters<typeof useSessionModel>[0];
type Mention = { name: string; description: string };

// Only the last workspace the agent opened in this thread can contribute local skills.
async function workspaceSkills(
  client: QueryClient,
  api: GatewayApi,
  id: string,
  session?: string,
): Promise<Mention[]> {
  if (!session) return [];
  const history = client.getQueryData<HistorySnapshot>(['history', id, session]);
  const latest = history?.tools
    .flatMap(([run, steps]) =>
      steps
        .filter((step) => step.toolName === 'use_workspace' && step.status === 'done' && !step.mcp)
        .map((step) => ({ run, step })),
    )
    .sort((a, b) => b.step.startedAt.localeCompare(a.step.startedAt))[0];
  if (!latest) return [];
  const { step, run } = latest;
  const details =
    step.brief || step.outputTruncated
      ? await api.toolStep(id, session, run, step.toolCallId)
      : step;
  if (!details.output) return [];
  const result = JSON.parse(details.output);
  if (!Array.isArray(result?.skillFiles)) return [];
  return result.skillFiles.flatMap((path: unknown) => {
    const name =
      typeof path === 'string' && path.match(/[\\/]skills[\\/]([\w-]+)[\\/]SKILL\.md$/)?.[1];
    return name ? [{ name, description: `Workspace · ${result.root}` }] : [];
  });
}

export async function mentions(client: QueryClient, api: GatewayApi, id: string, session?: string) {
  const sources = await Promise.allSettled([
    client.fetchQuery({
      queryKey: keys.skills(id),
      queryFn: () => api.skills(id),
      staleTime: 30000,
    }),
    client.fetchQuery({
      queryKey: keys.builtinSkills(id),
      queryFn: () => api.builtinSkills(id),
      staleTime: 30000,
    }),
    workspaceSkills(client, api, id, session),
  ]);
  const names = new Map<string, Mention>();
  for (const source of sources) {
    if (source.status === 'rejected') continue;
    for (const item of source.value) {
      if (
        ('enabled' in item && !item.enabled) ||
        ('archived' in item && item.archived) ||
        names.has(item.name)
      )
        continue;
      names.set(item.name, { name: item.name, description: item.description });
    }
  }
  if (!names.size && sources.some((source) => source.status === 'rejected'))
    throw new Error('Could not load skills.');
  return [...names.values()];
}

export function ChatComposer({
  settings,
  modelControl,
  ...props
}: ComponentProps<typeof Composer> & { settings: Settings }) {
  const router = useRouter();
  const controls = useSessionModel({
    ...settings,
    remembers: true,
    className: 'composer-model-control',
  });
  const client = useContext(QueryClientContext);
  const { api, profileId, session } = settings;
  const skills = useCallback(
    () => (client ? mentions(client, api, profileId, session?.id) : Promise.resolve([])),
    [client, api, profileId, session?.id],
  );
  return (
    <Composer
      {...props}
      modelControl={
        <>
          {modelControl}
          {controls.buttons}
        </>
      }
      commands={{ ...controls, skills, newChat: () => router.push(newChatPath(profileId)) }}
    />
  );
}
