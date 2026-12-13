import { listAgentSkills, setAgentSkill } from '@jian/protocol';
import { gatewayRequest, readJson } from './client';

export const agentSkillsApi = {
  list: (gatewayId: string, agentId: string, offset: number, signal: AbortSignal) =>
    readJson(
      listAgentSkills({
        ...gatewayRequest(gatewayId, signal),
        path: { agentId },
        query: { offset },
      }),
    ),
  set: (gatewayId: string, agentId: string, name: string, enabled: boolean) =>
    readJson(
      setAgentSkill({ ...gatewayRequest(gatewayId), path: { agentId, name }, body: { enabled } }),
    ),
};
