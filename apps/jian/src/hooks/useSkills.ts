import type { SkillsList } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { SkillSource } from '../lib/skills';
import {
  createSkill,
  deleteSkill,
  importSkill,
  listAgentSkills,
  listSkills,
  readPluginSkill,
  readSkill,
  setAgentSkill,
  switchSkill,
  updateSkill,
} from '../platform/skillsApi';
import { keys, messageOf } from './threadKeys';

const onError = (error: unknown) => {
  toast.error(messageOf(error));
};

export const useSkills = (gatewayUrl: string) =>
  useQuery({ queryKey: keys.skills(gatewayUrl), queryFn: () => listSkills(gatewayUrl) });

/** A skill with what it says. */
export const useSkill = (gatewayUrl: string, name: string | null) =>
  useQuery({
    queryKey: [...keys.skills(gatewayUrl), 'one', name],
    queryFn: () => readSkill(gatewayUrl, name ?? ''),
    enabled: name !== null,
    // One that was just deleted is not there however often it is asked for.
    retry: false,
  });

export const usePluginSkill = (
  gatewayUrl: string,
  plugin: { installId: string; name: string } | null,
) =>
  useQuery({
    queryKey: [...keys.skills(gatewayUrl), 'plugin', plugin?.installId, plugin?.name],
    queryFn: () => readPluginSkill(gatewayUrl, plugin?.installId ?? '', plugin?.name ?? ''),
    enabled: plugin !== null,
    retry: false,
  });

export function useSkillActions(gatewayUrl: string) {
  const client = useQueryClient();
  // What an agent may read changes with the library, so all of it is under the same key.
  const onSettled = () => client.invalidateQueries({ queryKey: keys.skills(gatewayUrl) });
  const create = useMutation({
    mutationFn: (markdown: string) => createSkill(gatewayUrl, markdown),
    onError,
    onSettled,
  });
  const update = useMutation({
    mutationFn: ({
      name,
      ...change
    }: {
      name: string;
      markdown: string;
      expectedVersion: number;
    }) => updateSkill(gatewayUrl, name, change),
    onError,
    onSettled,
  });
  const bring = useMutation({
    mutationFn: (source: SkillSource) => importSkill(gatewayUrl, source),
    onError,
    onSettled,
  });
  const remove = useMutation({
    mutationFn: (name: string) => deleteSkill(gatewayUrl, name),
    onError,
    onSettled,
  });
  const listKey = keys.skills(gatewayUrl);
  const flipKey = [...listKey, 'flip'];
  const flip = useMutation({
    mutationKey: flipKey,
    // One after another: two that crossed would leave the first as the last.
    scope: { id: flipKey.join(' ') },
    mutationFn: ({ name, available }: { name: string; available: boolean }) =>
      switchSkill(gatewayUrl, name, available),
    // As it was asked for, until the gateway says how it is.
    onMutate: async ({ name, available }) => {
      await client.cancelQueries({ queryKey: listKey, exact: true });
      client.setQueryData<SkillsList>(
        listKey,
        (list) =>
          list && {
            ...list,
            items: list.items.map((one) => (one.name === name ? { ...one, available } : one)),
          },
      );
    },
    onError,
    // Read once the last is kept: before it, those that wait would be shown as they were.
    onSettled: () => (client.isMutating({ mutationKey: flipKey }) > 1 ? undefined : onSettled()),
  });
  return { create, update, bring, remove, flip };
}

/** Every skill, and whether the agent may read it. */
export function useAgentSkills(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const queryKey = [...keys.skills(gatewayUrl), 'agent', agentId];
  const list = useQuery({
    queryKey,
    queryFn: async () => (await listAgentSkills(gatewayUrl, agentId)).items,
  });
  const set = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      setAgentSkill(gatewayUrl, agentId, name, enabled),
    onError,
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  return { ...list, set };
}
