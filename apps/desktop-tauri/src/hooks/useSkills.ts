import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { SkillSource } from '../lib/skills';
import {
  createSkill,
  deleteSkill,
  importSkill,
  listAgentSkills,
  listSkills,
  readSkill,
  setAgentSkill,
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
  return { create, update, bring, remove };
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
