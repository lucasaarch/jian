import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { type CloudPlugin, cloudPluginsApi } from '../../api/jian-cloud';
import { cloudAccountsQuery } from '../../queries/cloud-plugins';
import { resetProjectRepositories } from '../../queries/project-repositories';
import { Button } from '../ui/Button';

export function CloudPluginConnect({
  gatewayId,
  plugin,
  onConnected,
}: {
  gatewayId: string;
  plugin: CloudPlugin;
  onConnected: () => void;
}) {
  const client = useQueryClient();
  const provider = plugin === 'github' ? 'GitHub' : 'Notion';
  const [browserError, setBrowserError] = useState<string>();
  const start = useMutation({
    mutationFn: () => cloudPluginsApi.start(gatewayId, plugin),
  });
  const flow = start.data;
  const status = useQuery({
    queryKey: ['jian-cloud', gatewayId, plugin, 'flow', flow?.id],
    queryFn: ({ signal }) => {
      if (!flow) throw new Error('Start a connection first.');
      return cloudPluginsApi.flow(gatewayId, plugin, flow.id, signal);
    },
    enabled: !!flow,
    retry: false,
    refetchIntervalInBackground: true,
    refetchInterval: ({ state }) =>
      state.status !== 'error' &&
      (!state.data || state.data.status === 'pending' || state.data.status === 'exchanging')
        ? 1500
        : false,
  });
  const complete = useMutation({
    mutationFn: (installationId?: string) => {
      if (!flow) throw new Error('Start a connection first.');
      return cloudPluginsApi.complete(gatewayId, plugin, flow.id, installationId);
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: cloudAccountsQuery(gatewayId, plugin).queryKey }),
        ...(plugin === 'github' ? [resetProjectRepositories(client, gatewayId)] : []),
      ]);
      onConnected();
    },
  });

  async function open(value: string, install = false) {
    setBrowserError(undefined);
    try {
      const url = new URL(value);
      const origin = plugin === 'github' ? 'https://github.com' : 'https://api.notion.com';
      const path = plugin === 'github' ? '/login/oauth/authorize' : '/v1/oauth/authorize';
      const validPath = install
        ? plugin === 'github' && /^\/apps\/[a-z0-9-]+\/installations\/new$/.test(url.pathname)
        : url.pathname === path;
      if (url.origin !== origin || url.username || url.password || !validPath)
        throw new Error('Unexpected authorization URL.');
      await window.jian.openLink(url.href);
    } catch {
      setBrowserError(`Could not open ${provider} in your browser.`);
    }
  }

  function begin() {
    setBrowserError(undefined);
    complete.reset();
    start.mutate(undefined, { onSuccess: ({ authorizeUrl }) => void open(authorizeUrl) });
  }

  const installUrl = flow?.installUrl;
  const outcome = status.data;
  const waiting =
    flow && (!outcome || outcome.status === 'pending' || outcome.status === 'exchanging');
  const error =
    browserError ?? complete.error?.message ?? start.error?.message ?? status.error?.message;
  const restart = status.isError || outcome?.status === 'failed' || outcome?.status === 'claimed';
  return (
    <div className="grid gap-3">
      <h2 className="font-medium">Connect with {provider}</h2>
      {error ? (
        <p role="alert" className="text-sm text-bad-ink">
          {error}
        </p>
      ) : null}
      {!flow || restart ? (
        <div>
          {outcome?.status === 'failed' ? (
            <p role="status" className="mb-2 text-sm text-muted">
              Authorization expired or failed.
            </p>
          ) : null}
          <Button type="button" variant="primary" disabled={start.isPending} onClick={begin}>
            {start.isPending ? 'Opening…' : restart ? 'Start again' : `Continue with ${provider}`}
          </Button>
        </div>
      ) : null}
      {waiting && !restart ? (
        <div className="grid justify-items-start gap-2">
          <p role="status" className="text-sm text-muted">
            Finish authorization in your browser.
          </p>
          <Button type="button" onClick={() => void open(flow.authorizeUrl)}>
            <ExternalLink size={14} aria-hidden="true" /> Open again
          </Button>
        </div>
      ) : null}
      {outcome?.status === 'install_required' && installUrl ? (
        <div className="grid justify-items-start gap-2">
          <p className="text-sm text-muted">
            Install the Jian GitHub App on the account you want to connect.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void open(installUrl, true)}>
              Install GitHub App
            </Button>
            <Button type="button" disabled={start.isPending} onClick={begin}>
              I installed the app
            </Button>
          </div>
        </div>
      ) : null}
      {outcome?.status === 'ready' && 'installations' in outcome ? (
        <div className="grid justify-items-start gap-2">
          <p className="text-sm text-muted">Choose a GitHub installation to connect.</p>
          {outcome.installations.map(({ id, login }) => (
            <Button
              key={id}
              type="button"
              disabled={complete.isPending}
              onClick={() => complete.mutate(id)}
            >
              Connect {login}
            </Button>
          ))}
        </div>
      ) : null}
      {outcome?.status === 'ready' && 'workspace' in outcome && outcome.workspace ? (
        <Button
          type="button"
          disabled={complete.isPending}
          onClick={() => complete.mutate(undefined)}
        >
          Connect {outcome.workspace.workspaceName ?? 'Notion workspace'}
        </Button>
      ) : null}
    </div>
  );
}
