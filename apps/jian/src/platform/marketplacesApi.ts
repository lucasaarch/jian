import type {
  AddMarketplaceRequest,
  AgentPluginSkillsList,
  AgentPluginSkillView,
  InstalledPluginDetail,
  InstalledPluginsList,
  InstalledPluginView,
  InstallPluginRequest,
  MarketplacesList,
  MarketplaceView,
  PluginPreview,
  PluginUpdatePreview,
  SetPluginSkillRequest,
} from '@jian/protocol';
import { request } from './gatewayApi';

const marketplacePath = (id: string) => `/v1/plugin-marketplaces/${encodeURIComponent(id)}`;
const installPath = (id: string) => `/v1/plugin-installs/${encodeURIComponent(id)}`;

export const listMarketplaces = (url: string): Promise<MarketplacesList> =>
  request(url, '/v1/plugin-marketplaces');

export const addMarketplace = (url: string, repo: string): Promise<MarketplaceView> =>
  request(url, '/v1/plugin-marketplaces', {
    method: 'POST',
    body: JSON.stringify({ repo } satisfies AddMarketplaceRequest),
  });

export const removeMarketplace = (url: string, id: string): Promise<null> =>
  request(url, marketplacePath(id), { method: 'DELETE' });

export const refreshMarketplace = (url: string, id: string): Promise<MarketplaceView> =>
  request(url, `${marketplacePath(id)}/refresh`, { method: 'POST' });

export const previewMarketplacePlugin = (
  url: string,
  marketplaceId: string,
  name: string,
): Promise<PluginPreview> =>
  request(url, `${marketplacePath(marketplaceId)}/plugins/${encodeURIComponent(name)}`);

export const installMarketplacePlugin = (
  url: string,
  marketplaceId: string,
  name: string,
  body: InstallPluginRequest,
): Promise<InstalledPluginView> =>
  request(url, `${marketplacePath(marketplaceId)}/plugins/${encodeURIComponent(name)}/install`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const listPluginInstalls = (url: string): Promise<InstalledPluginsList> =>
  request(url, '/v1/plugin-installs');

export const getPluginInstall = (url: string, id: string): Promise<InstalledPluginDetail> =>
  request(url, installPath(id));

export const uninstallPlugin = (url: string, id: string): Promise<null> =>
  request(url, installPath(id), { method: 'DELETE' });

export const downloadPlugin = (url: string, id: string, machine: string): Promise<null> =>
  request(url, `${installPath(id)}/machines/${encodeURIComponent(machine)}`, { method: 'POST' });

export const previewPluginUpdate = (url: string, id: string): Promise<PluginUpdatePreview> =>
  request(url, `${installPath(id)}/update`);

export const updatePluginInstall = (
  url: string,
  id: string,
  body: InstallPluginRequest,
): Promise<InstalledPluginView> =>
  request(url, `${installPath(id)}/update`, { method: 'POST', body: JSON.stringify(body) });

export const listAgentPluginSkills = (
  url: string,
  agentId: string,
): Promise<AgentPluginSkillsList> =>
  request(url, `/v1/agents/${encodeURIComponent(agentId)}/plugin-skills`);

export const setAgentPluginSkill = (
  url: string,
  agentId: string,
  installId: string,
  skill: string,
  enabled: boolean,
): Promise<AgentPluginSkillView> =>
  request(
    url,
    `/v1/agents/${encodeURIComponent(agentId)}/plugin-skills/${encodeURIComponent(installId)}/${encodeURIComponent(skill)}`,
    { method: 'PUT', body: JSON.stringify({ enabled } satisfies SetPluginSkillRequest) },
  );
