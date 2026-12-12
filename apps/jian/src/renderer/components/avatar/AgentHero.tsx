import type { GetAgentResponse } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef } from 'react';
import { agentNameSize } from '../../lib/agents/name';
import { AgentFace } from './AgentFace';

const travel = { duration: 1.05, ease: [0.23, 1, 0.32, 1] } as const;

/**
 * The agent's face shares a layout id with onboarding. During arrival, the name travels from
 * the form and provides a focus target while the shell opens.
 */
export function AgentHero({
  agent,
  place = 'shell',
  release,
  faceClassName,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'>;
  /** Where it stands. Motion lets the hero travel only between places that differ. */
  place?: 'arrival' | 'shell';
  /** When the face, having drawn itself in, lets go, in seconds. Without it the face is still. */
  release?: number;
  faceClassName: string;
}) {
  const still = useReducedMotion() ?? false;
  const heading = useRef<HTMLHeadingElement>(null);
  const layout = still ? { duration: 0 } : travel;

  useEffect(() => {
    if (place === 'arrival') heading.current?.focus({ preventScroll: true });
  }, [place]);

  return (
    <div className="grid w-full justify-items-center gap-5 select-none">
      <motion.div
        role={place === 'shell' ? 'img' : undefined}
        aria-label={place === 'shell' ? agent.name : undefined}
        layoutId="agent-face"
        layoutDependency={place}
        layoutCrossfade={false}
        transition={{ layout }}
      >
        {/* Its own box: the travel belongs to the surrounding one, and both are transforms. */}
        <motion.div
          animate={release && !still ? { scale: [1, 1, 0.82, 1.08, 1] } : undefined}
          transition={
            release
              ? {
                  duration: release + 0.7,
                  times: [0, release - 0.5, release, release + 0.16, release + 0.7].map(
                    (at) => at / (release + 0.7),
                  ),
                  ease: ['linear', [0.5, 0, 0.3, 1], [0.2, 0, 0.2, 1], [0.3, 0, 0.2, 1]],
                }
              : undefined
          }
        >
          <AgentFace agent={agent} pettable className={faceClassName} />
        </motion.div>
      </motion.div>
      {place === 'arrival' ? (
        <motion.div
          layoutId="agent-name"
          layout="position"
          layoutDependency={place}
          layoutCrossfade={false}
          transition={{ layout }}
          className="w-full max-w-3xl @container"
        >
          <h1
            ref={heading}
            tabIndex={-1}
            className="flex h-[1.1em] items-center justify-center font-hero font-black uppercase leading-[0.9] tracking-[0.01em] whitespace-nowrap text-ink outline-none"
            style={{ fontSize: agentNameSize(agent.name) }}
          >
            {agent.name}
          </h1>
        </motion.div>
      ) : null}
    </div>
  );
}
