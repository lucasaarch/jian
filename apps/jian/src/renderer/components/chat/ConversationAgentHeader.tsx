import type { GetAgentResponse } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { Mood } from '../../lib/bot/botLife';
import { AgentFace } from '../avatar/AgentFace';

const AVATAR_TRAVEL_SECONDS = 0.46;

export function ConversationAgentHeader({
  agent,
  mood,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'>;
  mood: Mood;
}) {
  const still = useReducedMotion();
  const traveling = useRef(false);
  const nameFallback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [showName, setShowName] = useState(false);

  useEffect(() => {
    // Let Motion start the shared avatar transition first. Existing chats can mount in place.
    let nextFrame = 0;
    const frame = requestAnimationFrame(() => {
      nextFrame = requestAnimationFrame(() => {
        if (!traveling.current) setShowName(true);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(nextFrame);
      clearTimeout(nameFallback.current);
    };
  }, []);
  return (
    <section
      aria-label="Conversation agent"
      className="pointer-events-none absolute inset-x-0 -top-2 z-2 flex flex-col items-center px-5 select-none"
    >
      <motion.div
        layoutId="agent-face"
        layoutDependency="conversation-header"
        layoutCrossfade={false}
        onLayoutAnimationStart={() => {
          traveling.current = true;
          clearTimeout(nameFallback.current);
          // A shared layout handoff can lose its completion callback if the origin unmounts.
          nameFallback.current = setTimeout(() => {
            traveling.current = false;
            setShowName(true);
          }, AVATAR_TRAVEL_SECONDS * 1_000);
        }}
        onLayoutAnimationComplete={() => {
          clearTimeout(nameFallback.current);
          traveling.current = false;
          setShowName(true);
        }}
        transition={{
          layout: { duration: still ? 0 : AVATAR_TRAVEL_SECONDS, ease: [0.23, 1, 0.32, 1] },
        }}
        className="pointer-events-auto relative [app-region:no-drag]"
      >
        <AgentFace agent={agent} mood={mood} pettable className="size-11" />
      </motion.div>
      <motion.h2
        initial={false}
        animate={{ opacity: still || showName ? 1 : 0 }}
        transition={{ duration: still ? 0 : 0.14, ease: 'easeOut' }}
        className="relative max-w-full truncate rounded-full border border-glass-edge bg-surface px-2.5 py-0.5 text-xs font-medium leading-4 text-ink"
      >
        {agent.name}
      </motion.h2>
    </section>
  );
}
