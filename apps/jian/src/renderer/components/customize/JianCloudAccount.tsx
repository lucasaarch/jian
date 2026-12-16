import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { cloudPluginsApi } from '../../api/jian-cloud';
import jianLogo from '../../assets/jian.svg?no-inline';
import githubLogo from '../../assets/plugin-logos/github.svg?no-inline';
import { cloudStatusQuery } from '../../queries/cloud-plugins';
import { resetProjectRepositories } from '../../queries/project-repositories';
import { Button } from '../ui/Button';
import { Overlay } from '../ui/Overlay';

export function JianCloudAccount({ gatewayId }: { gatewayId: string }) {
  const client = useQueryClient();
  const query = cloudStatusQuery();
  const [open, setOpen] = useState(false);
  const account = useQuery({
    ...query,
    refetchIntervalInBackground: true,
    refetchInterval: ({ state }) => (open && state.data?.status === 'authorizing' ? 1_500 : false),
  });
  const start = useMutation({
    mutationFn: cloudPluginsApi.startAccount,
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: query.queryKey });
      client.setQueryData(query.queryKey, { status: 'authorizing' });
    },
  });
  const unlink = useMutation({
    mutationFn: cloudPluginsApi.unlinkAccount,
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: query.queryKey });
      client.setQueryData(query.queryKey, { status: 'disconnected' });
      await resetProjectRepositories(client, gatewayId);
      client.removeQueries({
        queryKey: ['jian-cloud'],
        predicate: ({ queryKey }) => queryKey.length > 2,
      });
      setOpen(false);
    },
  });

  const current = account.data;
  const error =
    start.error?.message ??
    unlink.error?.message ??
    account.error?.message ??
    (current?.status === 'disconnected' ? current.error : undefined);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="field"
        onClick={() => {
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
                      ? 'Waiting for GitHub'
                      : 'Sign in to Jian Cloud'}
                </h2>
                <p className="text-sm leading-relaxed text-muted">
                  {current?.status === 'authorizing'
                    ? 'Finish signing in in your browser.'
                    : 'Access your Jian Cloud account and connected plugins.'}
                </p>
              </div>
            </header>
            <div className="grid w-full gap-3">
              {error ? (
                <p role="alert" className="text-sm text-bad-ink">
                  {error}
                </p>
              ) : null}
              {current?.status === 'connected' ? (
                <>
                  <p role="status" className="text-sm">
                    Signed in as <span className="font-medium">{current.login}</span>
                  </p>
                  <Button type="button" disabled={unlink.isPending} onClick={() => unlink.mutate()}>
                    Sign out
                  </Button>
                </>
              ) : current?.status === 'authorizing' ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={unlink.isPending}
                  onClick={() => unlink.mutate()}
                >
                  Cancel sign-in
                </Button>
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
