import type { AgentSummary } from '@jian/protocol';
import { AnimatePresence, LayoutGroup, motion, useIsPresent, useReducedMotion } from 'motion/react';
import { type ReactNode, useState } from 'react';
import { AppShell } from './AppShell';
import { Arrival } from './Arrival';
import { NewAgent } from './creation/NewAgent';
import { Toolbar } from './Toolbar';
import { Welcome, type WelcomeProps } from './Welcome';

type Phase =
  | { name: 'welcome' }
  | { name: 'creating'; from: string }
  | { name: 'arrival'; agent: AgentSummary; existing: boolean }
  | { name: 'shell'; place?: string; entering: boolean };

export interface HomeProps extends Omit<WelcomeProps, 'onComplete'> {
  welcomeCompleted: boolean;
  onWelcomeCompleted: () => void;
}

/**
 * The welcome, the agent's arrival and the shell, and from the shell the making of another agent,
 * which arrives as the first one did. The phase is decided once, when the setup is first known:
 * creating an agent refreshes the setup, and that must not skip the arrival.
 */
export function Home({ welcomeCompleted, onWelcomeCompleted, ...welcome }: HomeProps) {
  const [phase, setPhase] = useState<Phase>(() =>
    welcomeCompleted && welcome.agents.length > 0
      ? { name: 'shell', entering: false }
      : { name: 'welcome' },
  );
  // An agent's face and name travel from phase to phase of one act, from where it is made to where
  // it lives. Another act is of another agent, and theirs do not become one another.
  const [act, setAct] = useState(0);
  const begin = (next: Phase) => {
    setAct((current) => current + 1);
    setPhase(next);
  };
  const { agents, ...creation } = welcome;

  return (
    <AnimatePresence>
      <Scene key={`${act} ${phase.name}`} bare={phase.name === 'shell'}>
        <LayoutGroup id={String(act)}>
          {phase.name === 'welcome' ? (
            <Stage>
              <Welcome
                {...welcome}
                onComplete={(agent, existing) => {
                  onWelcomeCompleted();
                  setPhase({ name: 'arrival', agent, existing });
                }}
              />
            </Stage>
          ) : phase.name === 'creating' ? (
            <Stage>
              <NewAgent
                {...creation}
                onComplete={(agent) => setPhase({ name: 'arrival', agent, existing: false })}
                onCancel={() => begin({ name: 'shell', place: phase.from, entering: false })}
              />
            </Stage>
          ) : phase.name === 'arrival' ? (
            <Arrival
              agent={phase.agent}
              existing={phase.existing}
              onDone={() => setPhase({ name: 'shell', place: phase.agent.id, entering: true })}
            />
          ) : (
            <AppShell
              mode={welcome.mode}
              gatewayUrl={welcome.gatewayUrl}
              agents={agents}
              initialPlace={phase.place}
              entering={phase.entering}
              onCreateAgent={(from) => begin({ name: 'creating', from })}
            />
          )}
        </LayoutGroup>
      </Scene>
    </AnimatePresence>
  );
}

const Stage = ({ children }: { children: ReactNode }) => (
  <div className="grid min-h-full place-items-center px-5 py-12 md:px-12">{children}</div>
);

/**
 * One phase over the whole window. The one leaving fades under the next and takes no input. The
 * shell comes `bare`: its columns have toolbars and scrolling of their own.
 */
function Scene({ bare, children }: { bare: boolean; children: ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotion() ?? false;

  return (
    <motion.div
      className="absolute inset-0 flex flex-col"
      style={{ zIndex: present ? 1 : 0 }}
      inert={!present}
      exit={{ opacity: 0 }}
      transition={{ duration: still ? 0 : 0.2, ease: 'easeOut' }}
    >
      {bare ? (
        children
      ) : (
        <>
          <Toolbar />
          <motion.div
            layoutScroll
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none"
          >
            {children}
          </motion.div>
        </>
      )}
    </motion.div>
  );
}
