'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { GatewayApi } from '../../lib/api';
import { useAgent } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import type { SectionActions } from '../props';

/** The skills that ship with the gateway, each with whether the agent has it on. */
export function useBuiltinSkills(api: GatewayApi) {
  const { id } = useAgent();
  const builtIn = useQuery({
    queryKey: keys.builtinSkills(id),
    queryFn: () => api.builtinSkills(id),
  });
  const error = builtIn.error
    ? builtIn.error instanceof Error
      ? builtIn.error.message
      : 'Could not load.'
    : '';

  return { skills: builtIn.data ?? [], loading: builtIn.isPending, error };
}

const switchedMessage = (name: string, on: boolean) =>
  on ? `${name} switched on.` : `${name} switched off.`;

/**
 * Which skills are on, for this agent, and the switch: the library's and the built-in ones are
 * switched the same way, by name, which the two never share. A switch moves the moment it is
 * pressed, while the gateway is told; refused, it goes back to what the gateway holds, and the
 * refusal is said.
 */
export function useSkillSwitches(
  skills: { name: string; enabled: boolean }[],
  { api, mutate }: Pick<SectionActions, 'api' | 'mutate'>,
) {
  const { id } = useAgent();
  const client = useQueryClient();
  // What was pressed and not yet answered, over what the gateway last said.
  const [pressed, setPressed] = useState<Record<string, boolean>>({});

  const enabled = (name: string) =>
    pressed[name] ?? skills.find((skill) => skill.name === name)?.enabled ?? true;

  const flip = async (name: string, on: boolean) => {
    setPressed((current) => ({ ...current, [name]: on }));
    await mutate(
      async () => {
        await api.setSkillEnabled(id, name, on);
        // Read again before the press lets go, or the switch would show the old value a moment.
        await Promise.all([
          client.invalidateQueries({ queryKey: keys.skills(id) }),
          client.invalidateQueries({ queryKey: keys.builtinSkills(id) }),
        ]);
      },
      switchedMessage(name, on),
    );
    setPressed(({ [name]: _settled, ...rest }) => rest);
  };

  return { enabled, flip };
}
