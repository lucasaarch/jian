import { motion, useReducedMotion } from 'motion/react';
import type { IdentityDraft } from '../../lib/agents/identity';
import { SETTLE_EASE } from '../../lib/animation/easing';
import { AgentFace } from '../avatar/AgentFace';
import { FaceActions } from '../avatar/FaceActions';
import { AgentNameInput } from './AgentNameInput';

interface IdentityStepProps {
  draft: IdentityDraft;
  change: (draft: IdentityDraft) => void;
  busy: boolean;
}

export function IdentityStep({ draft, change, busy }: IdentityStepProps) {
  const disabled = busy;
  const still = useReducedMotion() ?? false;

  return (
    <div className="grid pb-8">
      <motion.section
        aria-label="Agent preview"
        initial={still ? false : { opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: still ? 0 : 0.6, delay: still ? 0 : 0.08, ease: SETTLE_EASE }}
        // The stepper clips its pane, and a hat rises above the face.
        className="grid justify-items-center gap-5 pt-8 text-center"
      >
        <div className="grid justify-items-center gap-4">
          <motion.div
            layoutId="agent-face"
            layoutDependency="agent-creation"
            className="grid *:col-start-1 *:row-start-1"
          >
            <AgentFace agent={draft} pettable className="size-32 text-5xl font-semibold" />
          </motion.div>
          <FaceActions
            agent={draft}
            disabled={disabled}
            onChange={(avatar) => change({ ...draft, avatar })}
          />
        </div>
        <AgentNameInput
          name={draft.name}
          change={(name) => change({ ...draft, name })}
          disabled={disabled}
        />
      </motion.section>
    </div>
  );
}
