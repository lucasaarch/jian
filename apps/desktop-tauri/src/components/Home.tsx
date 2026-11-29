import type { AgentSummary } from '@jian/protocol';
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import { type ReactNode, useState } from 'react';
import { AppShell } from './AppShell';
import { Arrival } from './Arrival';
import { Welcome, type WelcomeProps } from './Welcome';

type Phase =
  | { name: 'welcome' }
  | { name: 'arrival'; agent: AgentSummary; existing: boolean }
  | { name: 'shell'; agent?: AgentSummary };

export interface HomeProps extends Omit<WelcomeProps, 'onComplete'> {
  welcomeCompleted: boolean;
  onWelcomeCompleted: () => void;
}

/**
 * The welcome, the agent's arrival and the shell. The phase is decided once, when the setup is
 * first known: creating an agent refreshes the setup, and that must not skip the arrival.
 */
export function Home({ welcomeCompleted, onWelcomeCompleted, ...welcome }: HomeProps) {
  const [phase, setPhase] = useState<Phase>(() =>
    welcomeCompleted && welcome.agents.length > 0 ? { name: 'shell' } : { name: 'welcome' },
  );

  return (
    <AnimatePresence initial={false}>
      <Scene key={phase.name}>
        {phase.name === 'welcome' ? (
          <div className="grid min-h-full place-items-center px-5 py-12 md:px-12">
            <Welcome
              {...welcome}
              onComplete={(agent, existing) => {
                onWelcomeCompleted();
                setPhase({ name: 'arrival', agent, existing });
              }}
            />
          </div>
        ) : phase.name === 'arrival' ? (
          <Arrival
            agent={phase.agent}
            existing={phase.existing}
            onDone={() => setPhase({ name: 'shell', agent: phase.agent })}
          />
        ) : (
          <AppShell
            agents={welcome.agents}
            initialAgentId={phase.agent?.id}
            entering={phase.agent !== undefined}
          />
        )}
      </Scene>
    </AnimatePresence>
  );
}

/** One phase over the whole pane. The one leaving fades under the next and takes no input. */
function Scene({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotion() ?? false;

  return (
    <motion.div
      layoutScroll
      className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-none"
      style={{ zIndex: present ? 1 : 0 }}
      inert={!present}
      exit={{ opacity: 0 }}
      transition={{ duration: still ? 0 : 0.2, ease: 'easeOut' }}
    >
      {children}
    </motion.div>
  );
}
