import { invoke } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, Update } from '@tauri-apps/plugin-updater';
import { useEffect, useRef, useState } from 'react';
import { useUpdateStore } from '../stores/updateStore';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { OverlayActions } from './Overlay';

export function DesktopUpdater({ enabled }: { enabled: boolean }) {
  const previews = useUpdateStore((state) => state.previews);
  const request = useUpdateStore((state) => state.request);
  const [update, setUpdate] = useState<Update | null>(null);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const updateRef = useRef<Update | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the request counter triggers a fresh check on the same channel.
  useEffect(() => {
    if (!enabled) return;

    let active = true;
    useUpdateStore.setState({ status: 'checking' });
    setUpdate(null);
    setError(null);
    const pending = previews
      ? invoke<ConstructorParameters<typeof Update>[0] | null>('desktop_preview_update').then(
          (metadata) => (metadata ? new Update(metadata) : null),
        )
      : check();
    void pending
      .then((candidate) => {
        if (!active) {
          if (candidate) void candidate.close();
          return;
        }
        updateRef.current = candidate;
        setUpdate(candidate);
        useUpdateStore.setState({ status: candidate ? 'available' : 'current' });
      })
      .catch((cause: unknown) => {
        if (active) {
          useUpdateStore.setState({ status: 'error' });
          console.warn('Could not check for Jian Desktop updates.', cause);
        }
      });

    return () => {
      active = false;
      const current = updateRef.current;
      updateRef.current = null;
      if (current) void current.close();
    };
  }, [enabled, previews, request]);

  const dismiss = () => {
    const current = updateRef.current;
    updateRef.current = null;
    setUpdate(null);
    setError(null);
    if (current) void current.close();
  };

  const install = async () => {
    const current = updateRef.current;
    if (!current) return;
    setInstalling(true);
    setError(null);
    try {
      await current.downloadAndInstall();
      await relaunch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The update could not be installed.');
      setInstalling(false);
    }
  };

  if (!update) return null;

  return (
    <Dialog
      open
      title="An update is available"
      closeButton={false}
      onOpenChange={(open) => {
        if (!open && !installing) dismiss();
      }}
    >
      <div className="grid gap-3 p-7">
        <h2 className="text-lg font-semibold tracking-tight">Jian {update.version} is available</h2>
        <p className="text-sm leading-relaxed text-muted">Restart Jian to install this update.</p>
        {update.body?.trim() ? (
          <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-muted">
            {update.body.trim()}
          </p>
        ) : null}
        {error ? (
          <p className="text-sm text-bad" role="alert">
            {error}
          </p>
        ) : null}
        <OverlayActions>
          <Button type="button" variant="ghost" disabled={installing} onClick={dismiss}>
            Later
          </Button>
          <Button type="button" disabled={installing} onClick={install} variant="primary">
            {installing ? 'Downloading and installing…' : 'Restart and install'}
          </Button>
        </OverlayActions>
      </div>
    </Dialog>
  );
}
