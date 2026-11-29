import type { AgentSummary } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef } from 'react';
import { AGENT_NAME_CLASS, agentNameSize } from '../lib/agentName';
import { AgentFace } from './AgentFace';

const travel = { duration: 1.05, ease: [0.23, 1, 0.32, 1] } as const;

/**
 * The agent's face and name. They share their layout ids with the welcome form, so between the
 * form, the arrival and the shell they travel instead of being drawn anew.
 */
export function AgentHero({
  agent,
  place,
  faceClassName,
}: {
  agent: AgentSummary;
  /** Where it stands. Motion lets the hero travel only between places that differ. */
  place: 'arrival' | 'shell';
  faceClassName: string;
}) {
  const still = useReducedMotion() ?? false;
  const heading = useRef<HTMLHeadingElement>(null);
  const layout = still ? { duration: 0 } : travel;

  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  return (
    <div className="grid w-full justify-items-center gap-5">
      <motion.div
        layoutId="agent-face"
        layoutDependency={place}
        layoutCrossfade={false}
        transition={{ layout }}
      >
        <AgentFace agent={agent} className={faceClassName} />
      </motion.div>
      <motion.div
        layoutId="agent-name"
        layout="position"
        layoutDependency={place}
        layoutCrossfade={false}
        transition={{ layout }}
        className="w-full max-w-3xl [container-type:inline-size]"
      >
        <h1
          ref={heading}
          tabIndex={-1}
          className={`flex h-[1.1em] items-center justify-center text-ink outline-none ${AGENT_NAME_CLASS}`}
          style={{ fontSize: agentNameSize(agent.name) }}
        >
          {agent.name}
        </h1>
      </motion.div>
    </div>
  );
}
