import type { CreateAgentResponse } from '@jian/protocol';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import type { IdentityDraft } from '../../lib/agents/identity';
import { capitalizeAgentName } from '../../lib/agents/name';
import { agentRoles } from '../../lib/agents/roles';
import { defaultBot, encodeBot } from '../../lib/bot/descriptor';
import { createAgentMutation } from '../../queries/agents';
import { providersQuery } from '../../queries/providers';

export function useAgentCreation({
  gateways,
  initialGateway,
  onCancel,
  onComplete,
}: {
  gateways: GatewayConnection[];
  initialGateway: GatewayConnection;
  onCancel: () => void;
  onComplete: (gatewayId: string, agent: CreateAgentResponse) => void;
}) {
  // A gateway dropping offline must not silently send the draft to another one.
  const [destination, setDestination] = useState(initialGateway);
  const [draft, setDraft] = useState<IdentityDraft>(() => ({
    name: '',
    avatar: encodeBot(defaultBot),
    roleId: null,
  }));
  const [providerBusy, setProviderBusy] = useState(false);
  const creating = useRef(false);
  const available = gateways.some(({ id }) => id === destination.id);
  const providers = useQuery({ ...providersQuery(destination.id), enabled: available });
  const create = useMutation(createAgentMutation(destination.id));
  const busy = create.isPending || providerBusy;
  const name = capitalizeAgentName(draft.name.trim());

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || busy || creating.current) return;
    if (document.querySelector('[role=dialog]')) return;
    event.preventDefault();
    onCancel();
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return {
    destination,
    available,
    draft,
    setDraft,
    providers,
    busy,
    setProviderBusy,
    canCreate: available && Boolean(name && draft.roleId),
    selectGateway(gateway: GatewayConnection) {
      if (!busy && !creating.current) setDestination(gateway);
    },
    async submit() {
      const role = agentRoles.find(({ id }) => id === draft.roleId);
      if (!available || !role || !name || creating.current) return false;
      creating.current = true;
      try {
        const agent = await create.mutateAsync({
          name,
          role: role.id,
          instructions: null,
          avatar: draft.avatar,
        });
        onComplete(destination.id, agent);
        // Keep this pane in place until the arrival scene picks up the face and the name.
        return false;
      } finally {
        creating.current = false;
      }
    },
  };
}

export type AgentCreation = ReturnType<typeof useAgentCreation>;
