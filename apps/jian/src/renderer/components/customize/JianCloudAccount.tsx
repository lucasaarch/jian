import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { cloudPluginsApi } from '../../api/jian-cloud';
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
        <Overlay open onOpenChange={setOpen} title="Jian Cloud account" size="form">
          <div className="grid justify-items-start gap-3 p-7">
            <h2 className="font-medium">Jian Cloud account</h2>
            <p className="text-sm text-muted">{gatewayName}</p>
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
                  Signed in as {current.login}.
                </p>
                <p className="text-sm text-muted">
                  Disconnect this gateway to revoke its access. Your Cloud account and linked
                  plugins will still be available to your other gateways.
                </p>
                <Button type="button" disabled={unlink.isPending} onClick={() => unlink.mutate()}>
                  Disconnect gateway
                </Button>
              </>
            ) : current?.status === 'authorizing' ? (
              <>
                <p className="text-sm">
                  Check that GitHub returns you to a Jian Cloud page with this code before linking.
                </p>
                <p className="font-mono text-lg tracking-wider">{current.code}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => void openGitHub(current.authorizeUrl)}
                  >
                    Open GitHub
                  </Button>
                  <Button type="button" disabled={unlink.isPending} onClick={() => unlink.mutate()}>
                    Cancel sign-in
                  </Button>
                </div>
              </>
            ) : (
              <Button
                type="button"
                variant="primary"
                disabled={start.isPending || account.isPending}
                onClick={() => start.mutate()}
              >
                {start.isPending ? 'Starting…' : 'Continue with GitHub'}
              </Button>
            )}
          </div>
        </Overlay>
      ) : null}
    </>
  );
}
