import { useEffect, useRef } from 'react';
import type { DesktopBridge, DesktopUpdateState } from '../../../shared/desktop';
import { ToastAction, toast } from '../ui/Toaster';
import { UpdateProgress } from './UpdateProgress';

const updateToastId = 'desktop-app-update';
type UpdateBridge = Pick<
  DesktopBridge,
  'appUpdateState' | 'installAppUpdate' | 'onAppUpdateStateChange'
>;

/** Shows download progress and lets the user choose when the downloaded update restarts Jian. */
export function AppUpdateNotice({ bridge }: { bridge: UpdateBridge }) {
  const announcedVersion = useRef<string | undefined>(undefined);

  useEffect(() => {
    let receivedLiveState = false;

    function showState(state: DesktopUpdateState): void {
      if (state.status === 'downloading') {
        toast.loading('Downloading Jian update', {
          id: updateToastId,
          description: (
            <UpdateProgress label={`Version ${state.version}`} percent={state.percent} />
          ),
          action: <ToastAction loading>Downloading update</ToastAction>,
          duration: Number.POSITIVE_INFINITY,
          dismissible: false,
        });
        return;
      }

      toast.dismiss(updateToastId);
      if (state.status !== 'ready' || announcedVersion.current === state.version) return;

      announcedVersion.current = state.version;
      toast.success('Jian update is ready', {
        id: updateToastId,
        description: `Version ${state.version} has downloaded. Restart to install it.`,
        action: (
          <ToastAction onClick={() => void bridge.installAppUpdate()}>Restart now</ToastAction>
        ),
        duration: Number.POSITIVE_INFINITY,
      });
    }

    const unsubscribe = bridge.onAppUpdateStateChange((state) => {
      receivedLiveState = true;
      showState(state);
    });

    void bridge.appUpdateState().then((state) => {
      if (!receivedLiveState) showState(state);
    });

    return () => {
      unsubscribe();
      toast.dismiss(updateToastId);
    };
  }, [bridge]);

  return null;
}
