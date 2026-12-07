import type { InstallPluginRequest } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  addMarketplace,
  downloadPlugin,
  getPluginInstall,
  installMarketplacePlugin,
  listAgentPluginSkills,
  listMarketplaces,
  listPluginInstalls,
  previewMarketplacePlugin,
  previewPluginUpdate,
  refreshMarketplace,
  removeMarketplace,
  setAgentPluginSkill,
  uninstallPlugin,
  updatePluginInstall,
} from '../platform/marketplacesApi';
import { keys, messageOf } from './threadKeys';

/** Marketplaces and the installed plugins they offer. */
export function useMarketplaces(url: string) {
  return useQuery({
    queryKey: keys.marketplaces(url),
    queryFn: () => listMarketplaces(url),
    retry: false,
  });
}

/** A plugin's full bundle at the marketplace's last successful read. */
export function useMarketplacePlugin(url: string, id: string | null, name: string | null) {
  return useQuery({
    queryKey: keys.marketplacePreview(url, id ?? '', name ?? ''),
    queryFn: () => previewMarketplacePlugin(url, id ?? '', name ?? ''),
    enabled: id !== null && name !== null,
    retry: false,
  });
}

/** Shared invalidation for marketplace and install mutations. */
export function useMarketplaceActions(url: string) {
  const client = useQueryClient();
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: keys.marketplaces(url) }),
      client.invalidateQueries({ queryKey: keys.pluginInstalls(url) }),
      client.invalidateQueries({ queryKey: keys.skills(url) }),
    ]);
  const common = {
    onError: (error: unknown) => toast.error(messageOf(error)),
    onSettled: refresh,
  };
  return {
    add: useMutation({ mutationFn: (repo: string) => addMarketplace(url, repo), ...common }),
    remove: useMutation({ mutationFn: (id: string) => removeMarketplace(url, id), ...common }),
    refresh: useMutation({ mutationFn: (id: string) => refreshMarketplace(url, id), ...common }),
    install: useMutation({
      mutationFn: ({
        marketplaceId,
        name,
        body,
      }: {
        marketplaceId: string;
        name: string;
        body: InstallPluginRequest;
      }) => installMarketplacePlugin(url, marketplaceId, name, body),
      ...common,
    }),
    uninstall: useMutation({ mutationFn: (id: string) => uninstallPlugin(url, id), ...common }),
    download: useMutation({
      mutationFn: ({ id, machine }: { id: string; machine: string }) =>
        downloadPlugin(url, id, machine),
      onSuccess: () => toast.success('Plugin ready on this machine.'),
      onError: common.onError,
    }),
    update: useMutation({
      mutationFn: ({ id, body }: { id: string; body: InstallPluginRequest }) =>
        updatePluginInstall(url, id, body),
      ...common,
    }),
  };
}

/** All plugins installed on this gateway. */
export const usePluginInstalls = (url: string) =>
  useQuery({
    queryKey: keys.pluginInstalls(url),
    queryFn: () => listPluginInstalls(url),
    retry: false,
  });

/** One install's pinned bundle and source details. */
export const usePluginInstall = (url: string, id: string | null) =>
  useQuery({
    queryKey: keys.pluginInstall(url, id ?? ''),
    queryFn: () => getPluginInstall(url, id ?? ''),
    enabled: id !== null,
  });

export const usePluginUpdatePreview = (url: string, id: string | null) =>
  useQuery({
    queryKey: [...keys.pluginInstall(url, id ?? ''), 'update'],
    queryFn: () => previewPluginUpdate(url, id ?? ''),
    enabled: id !== null,
    retry: false,
  });

/** Skills contributed by installed plugins, with this bot's individual choices. */
export function useAgentPluginSkills(url: string, agentId: string) {
  const client = useQueryClient();
  const queryKey = keys.agentPluginSkills(url, agentId);
  const list = useQuery({ queryKey, queryFn: () => listAgentPluginSkills(url, agentId) });
  const set = useMutation({
    mutationFn: ({
      installId,
      skill,
      enabled,
    }: {
      installId: string;
      skill: string;
      enabled: boolean;
    }) => setAgentPluginSkill(url, agentId, installId, skill, enabled),
    onError: (error) => toast.error(messageOf(error)),
    onSettled: () => client.invalidateQueries({ queryKey, exact: true }),
  });
  return { ...list, set };
}
