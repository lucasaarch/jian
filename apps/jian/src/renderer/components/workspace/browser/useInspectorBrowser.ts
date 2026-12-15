import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import {
  type BrowserAction,
  type BrowserScope,
  type BrowserState,
  browserScopeKey,
  type InspectorBrowserBridge,
} from '../../../../shared/browser';

export function useInspectorBrowser(
  bridge: InspectorBrowserBridge | undefined,
  { gatewayId, agentId, conversationId }: BrowserScope,
  adoptDraft: boolean,
) {
  const scope = useMemo(
    () => ({ gatewayId, agentId, conversationId }),
    [gatewayId, agentId, conversationId],
  );
  const key = browserScopeKey(scope);
  const [state, setState] = useState<BrowserState>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();

  useLayoutEffect(() => {
    if (!bridge) return;
    let mounted = true;
    let received = false;
    const stop = bridge.onChanged((next) => {
      if (next.key !== key) return;
      received = true;
      setState(next);
    });
    void bridge.show(scope, adoptDraft).then(
      (next) => {
        if (mounted && !received) setState(next);
      },
      () => {
        if (mounted) setFailure({ key, message: 'The browser could not be opened.' });
      },
    );
    return () => {
      mounted = false;
      stop();
    };
  }, [bridge, scope, key, adoptDraft]);

  const run = useCallback(
    async (action: BrowserAction) => {
      setFailure(undefined);
      try {
        await bridge?.action(key, action);
        return true;
      } catch (error) {
        const raw = error instanceof Error ? error.message : '';
        const message = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        setFailure({ key, message: message || 'The browser action failed.' });
        return false;
      }
    },
    [bridge, key],
  );

  return {
    state: state?.key === key ? state : undefined,
    error: failure?.key === key ? failure.message : undefined,
    run,
  };
}
