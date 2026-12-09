import { useEffect, useState } from 'react';
import { onSessionChanged, type Session, sessionCurrent } from '../platform/desktop';
import { setGatewayCredential } from '../platform/gatewayApi';

/** `loading` until the host answers; then the session it keeps, or `null` for Welcome. */
export type SessionState = { status: 'loading' } | { status: 'ready'; session: Session | null };

/** The desktop app's session. The credential is set before anything is asked of the gateway. */
export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ status: 'loading' });

  useEffect(() => {
    const apply = (session: Session | null) => {
      setGatewayCredential(session?.token ?? '');
      setState({ status: 'ready', session });
    };
    let active = true;
    const stop = onSessionChanged(apply);
    sessionCurrent()
      .then((session) => active && apply(session))
      .catch((error: unknown) => {
        console.error('Could not read the session.', error);
        if (active) apply(null);
      });
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  return state;
}
