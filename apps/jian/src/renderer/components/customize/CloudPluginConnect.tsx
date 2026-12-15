import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ExternalLink, LoaderCircle, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type CloudPlugin, cloudPluginsApi } from '../../api/jian-cloud';
import githubLogo from '../../assets/plugin-logos/github.svg?no-inline';
import notionLogo from '../../assets/plugin-logos/notion.svg?no-inline';
import { cloudAccountsQuery } from '../../queries/cloud-plugins';
import { resetProjectRepositories } from '../../queries/project-repositories';
import { Button } from '../ui/Button';
import { Overlay } from '../ui/Overlay';

export function CloudPluginConnect({
  gatewayId,
  plugin,
  onClose,
}: {
  gatewayId: string;
  plugin: CloudPlugin;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const provider = plugin === 'github' ? 'GitHub' : 'Notion';
  const [browserError, setBrowserError] = useState<string>();
  const started = useRef(false);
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
      onClose();
    },
  });

  const open = useCallback(
    async (value: string, install = false) => {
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
    },
    [plugin, provider],
  );

  const startFlow = start.mutate;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startFlow(undefined, { onSuccess: ({ authorizeUrl }) => void open(authorizeUrl) });
  }, [open, startFlow]);

  function begin() {
    setBrowserError(undefined);
    complete.reset();
    startFlow(undefined, { onSuccess: ({ authorizeUrl }) => void open(authorizeUrl) });
  }

  const installUrl = flow?.installUrl;
  const outcome = status.data;
  const waiting =
    flow && (!outcome || outcome.status === 'pending' || outcome.status === 'exchanging');
  const installations =
    outcome?.status === 'ready' && 'installations' in outcome ? outcome.installations : undefined;
  const workspace =
    outcome?.status === 'ready' && 'workspace' in outcome ? outcome.workspace : undefined;
  const error =
    browserError ?? complete.error?.message ?? start.error?.message ?? status.error?.message;
  const restart =
    start.isError ||
    status.isError ||
    outcome?.status === 'failed' ||
    outcome?.status === 'claimed';

  return (
    <Overlay
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Connect ${provider}`}
      size="compact"
    >
      <div className="grid gap-5 px-6 pt-8 pb-6">
        <header className="grid justify-items-center gap-2 text-center">
          <img
            src={plugin === 'github' ? githubLogo : notionLogo}
            alt=""
            className="mb-1 size-8 dark:invert"
          />
          <h2 className="text-lg font-semibold">
            {installations
              ? 'Choose an installation'
              : workspace
                ? 'Confirm your workspace'
                : `Connect ${provider}`}
          </h2>
          {installations ? (
            <p className="text-sm text-muted">Select the GitHub account you want to connect.</p>
          ) : null}
        </header>
        {error ? (
          <p role="alert" className="text-center text-sm text-bad-ink">
            {error}
          </p>
        ) : null}
        {!flow && !restart ? (
          <p role="status" className="flex items-center justify-center gap-2 text-sm text-muted">
            <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden="true" />
            Opening {provider}…
          </p>
        ) : null}
        {restart ? (
          <div className="grid gap-2">
            {outcome?.status === 'failed' ? (
              <p role="status" className="text-center text-sm text-muted">
                Authorization expired or failed.
              </p>
            ) : null}
            <Button type="button" variant="primary" disabled={start.isPending} onClick={begin}>
              Try again
            </Button>
          </div>
        ) : null}
        {waiting && !restart ? (
          <div className="grid gap-2">
            <p role="status" className="text-center text-sm text-muted">
              Finish authorization in your browser.
            </p>
            <Button type="button" onClick={() => void open(flow.authorizeUrl)}>
              Open {provider} again <ExternalLink size={14} aria-hidden="true" />
            </Button>
          </div>
        ) : null}
        {outcome?.status === 'install_required' && installUrl ? (
          <div className="grid gap-2">
            <p className="text-center text-sm text-muted">
              Install the Jian GitHub App on the account you want to connect.
            </p>
            <Button type="button" variant="primary" onClick={() => void open(installUrl, true)}>
              Install GitHub App <ExternalLink size={14} aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" disabled={start.isPending} onClick={begin}>
              I installed the app
            </Button>
          </div>
        ) : null}
        {installations ? (
          <ul className="divide-y divide-glass-edge overflow-hidden rounded-control border border-glass-edge bg-panel">
            {installations.map(({ id, login }) => (
              <li key={id}>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-start gap-2.5 rounded-none px-3 text-left focus-visible:outline-offset-[-2px]"
                  aria-label={`Connect ${login}`}
                  disabled={complete.isPending}
                  onClick={() => complete.mutate(id)}
                >
                  <UserRound size={16} className="shrink-0 text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{login}</span>
                  {complete.isPending && complete.variables === id ? (
                    <LoaderCircle
                      size={14}
                      className="shrink-0 motion-safe:animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <ArrowRight size={14} className="shrink-0 text-muted" aria-hidden="true" />
                  )}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {workspace ? (
          <Button
            type="button"
            variant="primary"
            disabled={complete.isPending}
            onClick={() => complete.mutate(undefined)}
          >
            Connect {workspace.workspaceName ?? 'Notion workspace'}
          </Button>
        ) : null}
      </div>
    </Overlay>
  );
}
