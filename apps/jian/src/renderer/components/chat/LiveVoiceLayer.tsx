import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { LiveVoiceContext, useLiveVoiceSession } from '../../hooks/chat/useLiveVoice';
import { ConversationCallHud } from './ConversationCallHud';

export function LiveVoiceLayer({ children }: { children: ReactNode }) {
  const live = useLiveVoiceSession();

  return (
    <LiveVoiceContext.Provider value={live}>
      {children}
      <AnimatePresence initial={false}>
        {live.call ? (
          <CallOverlay key="live-call" center={live.call.origin.center}>
            <ConversationCallHud live={live} />
          </CallOverlay>
        ) : null}
      </AnimatePresence>
    </LiveVoiceContext.Provider>
  );
}

function CallOverlay({ center, children }: { center: number; children: ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotion();
  const hidden = { opacity: 0, y: still ? 0 : -4 };

  return (
    <div
      inert={!present}
      className="pointer-events-none fixed top-9 z-40 w-max max-w-full -translate-x-1/2"
      style={{ left: `clamp(min(7rem, 50%), ${center}%, max(50%, calc(100% - 7rem)))` }}
    >
      <motion.div
        initial={still ? false : hidden}
        animate={{ opacity: 1, y: 0 }}
        exit={hidden}
        transition={{ duration: still ? 0 : 0.18, ease: 'easeOut' }}
      >
        {children}
      </motion.div>
    </div>
  );
}
