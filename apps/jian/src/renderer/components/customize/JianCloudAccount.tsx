import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { cloudPluginsApi } from '../../api/jian-cloud';
import jianLogo from '../../assets/jian.svg?no-inline';
import githubLogo from '../../assets/plugin-logos/github.svg?no-inline';
import { cloudStatusQuery } from '../../queries/cloud-plugins';
import { resetProjectRepositories } from '../../queries/project-repositories';
import { Button } from '../ui/Button';
import { Overlay } from '../ui/Overlay';

export function JianCloudAccount({
  gatewayId,
  gatewayName,
}: {
  gatewayId: string;
  gatewayName: string;
}) {
  const client = useQueryClient();
  const query = cloudStatusQuery(gatewayId);
  const [open, setOpen] = useState(false);
  const [browserError, setBrowserError] = useState(false);
  const account = useQuery({
    ...query,
    refetchIntervalInBackground: true,
    refetchInterval: ({ state }) => (open && state.data?.status === 'authorizing' ? 1_500 : false),
  });
  const start = useMutation({
    mutationFn: () => cloudPluginsApi.startAccount(gatewayId),
    onSuccess: async (flow) => {
      await client.cancelQueries({ queryKey: query.queryKey });
      client.setQueryData(query.queryKey, { status: 'authorizing', ...flow });
    },
  });
  const unlink = useMutation({
    mutationFn: () => cloudPluginsApi.unlinkAccount(gatewayId),
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: query.queryKey });
      client.setQueryData(query.queryKey, { status: 'disconnected' });
      await resetProjectRepositories(client, gatewayId);
      client.removeQueries({ queryKey: ['jian-cloud', gatewayId, 'github'] });
      client.removeQueries({ queryKey: ['jian-cloud', gatewayId, 'notion'] });
      setOpen(false);
    },
  });

  async function openGitHub(value: string) {
    setBrowserError(false);
    try {
      const url = new URL(value);
      if (
        url.origin !== 'https://github.com' ||
        url.pathname !== '/login/oauth/authorize' ||
        url.username ||
        url.password
      )
        throw new Error('Unexpected GitHub authorization URL.');
      await window.jian.openLink(url.href);
    } catch {
      setBrowserError(true);
    }
  }

  const current = account.data;
  const error = start.error ?? unlink.error ?? account.error;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="field"
        onClick={() => {
          setBrowserError(false);
          start.reset();
          unlink.reset();
          setOpen(true);
          void account.refetch();
        }}
      >
        {current?.status === 'connected' ? current.login : 'Sign in to Jian Cloud'}
      </Button>
      {open ? (
        <Overlay open onOpenChange={setOpen} title="Jian Cloud account" size="compact">
          <div className="grid justify-items-center gap-6 px-8 pt-10 pb-8 text-center">
            <header className="grid justify-items-center gap-4">
              <img src={jianLogo} alt="" className="size-12 dark:invert" />
              <div className="grid gap-1.5">
                <h2 className="text-xl font-semibold tracking-tight">
                  {current?.status === 'connected'
                    ? 'Jian Cloud'
                    : current?.status === 'authorizing'
                      ? 'Link your gateway'
                      : 'Sign in to Jian Cloud'}
                </h2>
                <p className="text-sm leading-relaxed text-muted">
                  {current?.status === 'connected' ? (
                    gatewayName
                  ) : current?.status === 'authorizing' ? (
                    'Match this code on the Jian Cloud page before approving the link.'
                  ) : (
                    <>
                      Connect <span className="font-medium text-ink">{gatewayName}</span> to access
                      your plugins.
                    </>
                  )}
                </p>
              </div>
            </header>
            <div className="grid w-full gap-3">
              {error ? (
                <p role="alert" className="text-sm text-bad-ink">
                  {error.message}
                </p>
              ) : null}
              {browserError ? (
                <p role="alert" className="text-sm text-bad-ink">
                  Could not open GitHub in your browser.
                </p>
              ) : null}
              {current?.status === 'connected' ? (
                <>
                  <p role="status" className="text-sm">
                    Signed in as <span className="font-medium">{current.login}</span>
                  </p>
                  <p className="text-sm leading-relaxed text-muted">
                    Disconnecting revokes access for this gateway. Your other gateways keep their
                    access to your Cloud account and plugins.
                  </p>
                  <Button type="button" disabled={unlink.isPending} onClick={() => unlink.mutate()}>
                    Disconnect gateway
                  </Button>
                </>
              ) : current?.status === 'authorizing' ? (
                <>
                  <p className="select-all rounded-control border border-glass-edge bg-panel px-3 py-2.5 font-mono text-xl tracking-[0.2em]">
                    {current.code}
                  </p>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => void openGitHub(current.authorizeUrl)}
                  >
                    Open GitHub <ExternalLink size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={unlink.isPending}
                    onClick={() => unlink.mutate()}
                  >
                    Cancel sign-in
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  className="min-h-11"
                  disabled={start.isPending || account.isPending}
                  onClick={() => start.mutate()}
                >
                  <img src={githubLogo} alt="" className="size-4 invert dark:invert-0" />
                  {start.isPending ? 'Starting…' : 'Continue with GitHub'}
                </Button>
              )}
            </div>
          </div>
        </Overlay>
      ) : null}
    </>
  );
}
