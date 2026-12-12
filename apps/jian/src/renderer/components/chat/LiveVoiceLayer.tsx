import type { ReactNode } from 'react';
import { LiveVoiceContext, useLiveVoiceSession } from '../../hooks/chat/useLiveVoice';
import { ConversationCallHud } from './ConversationCallHud';

export function LiveVoiceLayer({ children }: { children: ReactNode }) {
  const live = useLiveVoiceSession();

  return (
    <LiveVoiceContext.Provider value={live}>
      {children}
      {live.call ? (
        <div
          className="pointer-events-none fixed top-9 z-40 w-max max-w-full -translate-x-1/2"
          style={{
            left: `clamp(min(7rem, 50%), ${live.call.origin.center}%, max(50%, calc(100% - 7rem)))`,
          }}
        >
          <ConversationCallHud live={live} />
        </div>
      ) : null}
    </LiveVoiceContext.Provider>
  );
}
