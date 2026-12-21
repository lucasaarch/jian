import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { DesktopUpdateState } from '../../../shared/desktop';
import { UpdateProgress } from '../startup/UpdateProgress';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';
import { DesktopBehaviorSettings } from './DesktopBehaviorSettings';

const releasesUrl = 'https://github.com/lucasaarch/jian/releases';
export function GeneralSettings() {
  const updatesId = useId();

  return (
    <Page title="General">
      {window.jian ? (
        <>
          <DesktopBehaviorSettings />
          <section aria-labelledby={updatesId} className="grid gap-3">
            <h2 id={updatesId} className="text-sm font-semibold">
              Updates
            </h2>
            <DesktopRelease />
          </section>
        </>
      ) : null}
    </Page>
  );
}

function DesktopRelease() {
  const version = useQuery({
    queryKey: ['desktop', 'app-version'],
    queryFn: () => window.jian.appVersion(),
    staleTime: Infinity,
    retry: false,
  });
  const [update, setUpdate] = useState<DesktopUpdateState>({ status: 'idle' });
  const [linkFailed, setLinkFailed] = useState(false);

  useEffect(() => {
    let receivedLiveState = false;
    const unsubscribe = window.jian.onAppUpdateStateChange((state) => {
      receivedLiveState = true;
      setUpdate(state);
    });

    void window.jian.appUpdateState().then((state) => {
      if (!receivedLiveState) setUpdate(state);
    });

    return unsubscribe;
  }, []);

  const isBusy = update.status === 'checking' || update.status === 'downloading';
  const updateDescription = getUpdateDescription(update);

  return (
    <Card className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <h3 className="text-sm font-medium">Jian Desktop</h3>
          <p className="text-sm text-muted" aria-live="polite">
            {version.data
              ? `Installed version ${version.data}`
              : version.isError
                ? 'Installed version unavailable.'
                : 'Reading installed version…'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="field"
            disabled={isBusy || update.status === 'unsupported' || update.status === 'ready'}
            onClick={() => void window.jian.checkForAppUpdates()}
          >
            Check for updates
          </Button>
          {update.status === 'ready' ? (
            <Button type="button" size="field" onClick={() => void window.jian.installAppUpdate()}>
              Restart to update
            </Button>
          ) : null}
          <Button
            type="button"
            size="field"
            onClick={() => {
              setLinkFailed(false);
              void window.jian.openLink(releasesUrl).catch(() => setLinkFailed(true));
            }}
          >
            View releases
            <ArrowUpRight size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>
      {updateDescription ? (
        <p aria-live="polite" className="text-sm text-muted">
          {updateDescription}
        </p>
      ) : null}
      {update.status === 'downloading' ? (
        <div aria-live="polite">
          <UpdateProgress
            label={`Downloading version ${update.version}`}
            percent={update.percent}
          />
        </div>
      ) : null}
      {linkFailed ? (
        <p role="alert" className="text-sm text-bad">
          Could not open the releases page.
        </p>
      ) : null}
    </Card>
  );
}

function getUpdateDescription(state: DesktopUpdateState): string | null {
  if (state.status === 'unsupported')
    return 'Automatic updates are available in installed versions.';
  if (state.status === 'up-to-date') return 'Jian is up to date.';
  if (state.status === 'downloading') return null;
  if (state.status === 'ready') return `Version ${state.version} is ready to install.`;
  if (state.status === 'error') return 'Could not check for updates. Try again.';
  return null;
}
