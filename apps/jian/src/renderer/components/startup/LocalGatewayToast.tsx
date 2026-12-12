import { ToastAction, toast } from '@jian/ui/toaster';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import { LocalGatewayUnavailableError } from '../../api/errors';
import type { GatewayConnectionState } from '../../hooks/useGatewayConnection';
import { gatewayKey } from '../../queries/gateway';
import { useLocalGatewayIssueStore } from '../../stores/localGatewayIssueStore';

const outageId = 'local-gateway-outage';
const restartId = 'local-gateway-restart';

export function LocalGatewayToast({
  state,
  visible,
  restart,
}: {
  state: GatewayConnectionState;
  visible: boolean;
  restart: () => Promise<void>;
}) {
  const client = useQueryClient();
  const unavailable = useLocalGatewayIssueStore((issue) => issue.unavailable);
  const [dismissed, setDismissed] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const restartFailed = useRef(false);
  const inFlight = useRef(false);
  const connecting = state === 'connecting';

  const runRestart = useCallback(
    function run() {
      if (inFlight.current) return;
      inFlight.current = true;
      setDismissed(true);
      setRestarting(true);
      toast.dismiss(outageId);
      toast.promise(Promise.resolve().then(restart), {
        id: restartId,
        loading: 'Restarting local gateway',
        description: 'Waiting for the gateway to reconnect.',
        action: <ToastAction loading>Restarting gateway</ToastAction>,
        dismissible: false,
        success: {
          message: 'Local gateway restarted',
          description: null,
          action: null,
          dismissible: true,
          duration: 5000,
        },
        error: () => {
          restartFailed.current = true;
          return {
            message: 'Could not restart local gateway',
            description: 'Try restarting the gateway again.',
            action: <ToastAction onClick={run}>Retry</ToastAction>,
            dismissible: true,
            duration: Number.POSITIVE_INFINITY,
          };
        },
        finally: () => {
          inFlight.current = false;
          setRestarting(false);
        },
      });
    },
    [restart],
  );

  useEffect(() => {
    if (state === 'unavailable') useLocalGatewayIssueStore.setState({ unavailable: true });
    if (state === 'connected') {
      if (restartFailed.current && !inFlight.current) toast.dismiss(restartId);
      restartFailed.current = false;
      useLocalGatewayIssueStore.setState({ unavailable: false });
      setDismissed(false);
      void client.refetchQueries({
        queryKey: gatewayKey(LOCAL_GATEWAY_ID),
        type: 'active',
        predicate: ({ state }) => state.error instanceof LocalGatewayUnavailableError,
      });
    }
  }, [client, state]);

  useEffect(() => {
    if (!visible || !unavailable || dismissed || restarting) {
      toast.dismiss(outageId);
      return;
    }

    const options = {
      id: outageId,
      duration: Number.POSITIVE_INFINITY,
      onDismiss: () => setDismissed(true),
    };
    if (connecting) {
      toast.loading('Starting local gateway', {
        ...options,
        description: 'Waiting for the gateway to reconnect.',
        action: <ToastAction loading>Starting gateway</ToastAction>,
      });
    } else {
      toast.warning('Local gateway unavailable', {
        ...options,
        description: 'Restart the gateway to resume local chats.',
        action: <ToastAction onClick={runRestart}>Restart gateway</ToastAction>,
      });
    }
  }, [connecting, dismissed, restarting, runRestart, unavailable, visible]);

  useEffect(
    () => () => {
      toast.dismiss(outageId);
      toast.dismiss(restartId);
    },
    [],
  );

  return null;
}
