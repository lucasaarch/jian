import type {
  AgentSkillsList,
  AgentSkillView,
  ImportSkillRequest,
  PluginSkillDetail,
  SkillSummary,
  SkillsList,
  SkillView,
  SwitchSkillRequest,
} from '@jian/protocol';
import type { SkillSource } from '../lib/skills';
import { request } from './gatewayApi';

const skill = (name: string) => `/v1/skills/${encodeURIComponent(name)}`;
const ofAgent = (agentId: string) => `/v1/agents/${encodeURIComponent(agentId)}/skills`;

export const listSkills = (gatewayUrl: string): Promise<SkillsList> =>
  request(gatewayUrl, '/v1/skills');

export const readSkill = (gatewayUrl: string, name: string): Promise<SkillView> =>
  request(gatewayUrl, skill(name));

export const readPluginSkill = (
  gatewayUrl: string,
  installId: string,
  name: string,
): Promise<PluginSkillDetail> =>
  request(
    gatewayUrl,
    `/v1/skills/plugins/${encodeURIComponent(installId)}/${encodeURIComponent(name)}`,
  );

export const createSkill = (gatewayUrl: string, markdown: string): Promise<SkillView> =>
  request(gatewayUrl, '/v1/skills', { method: 'POST', body: JSON.stringify({ markdown }) });

export const updateSkill = (
  gatewayUrl: string,
  name: string,
  change: { markdown: string; expectedVersion: number },
): Promise<SkillView> =>
  request(gatewayUrl, skill(name), { method: 'PUT', body: JSON.stringify(change) });

/** On in the workspace, or off for every agent. */
export const switchSkill = (
  gatewayUrl: string,
  name: string,
  available: boolean,
): Promise<SkillSummary> =>
  request(gatewayUrl, skill(name), {
    method: 'PATCH',
    body: JSON.stringify({ available } satisfies SwitchSkillRequest),
  });

export const deleteSkill = (gatewayUrl: string, name: string): Promise<null> =>
  request(gatewayUrl, skill(name), { method: 'DELETE' });

/** From a git repository. The same place again brings in what it says now. */
export const importSkill = (gatewayUrl: string, source: SkillSource): Promise<SkillView> =>
  request(gatewayUrl, '/v1/skills/import', {
    method: 'POST',
    body: JSON.stringify({ source: { kind: 'git', ...source } } satisfies ImportSkillRequest),
  });

export const listAgentSkills = (gatewayUrl: string, agentId: string): Promise<AgentSkillsList> =>
  request(gatewayUrl, ofAgent(agentId));

export const setAgentSkill = (
  gatewayUrl: string,
  agentId: string,
  name: string,
  enabled: boolean,
): Promise<AgentSkillView> =>
  request(gatewayUrl, `${ofAgent(agentId)}/${encodeURIComponent(name)}`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
