import type { AgentSummary } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { AgentFace } from './AgentFace';
import { AgentHero } from './AgentHero';

const settle = [0.23, 1, 0.32, 1] as const;

export function AppShell({
  agents,
  initialAgentId,
  entering = false,
}: {
  agents: AgentSummary[];
  initialAgentId?: string;
  /** Whether it opens around an agent that just arrived, and not on a plain start. */
  entering?: boolean;
}) {
  const still = useReducedMotion() ?? false;
  const [selectedId, setSelectedId] = useState(initialAgentId);
  const selected = agents.find((agent) => agent.id === selectedId) ?? agents[0];
  const animated = entering && !still;

  return (
    <div className="flex h-full">
      <motion.aside
        className="flex w-16 shrink-0 flex-col gap-2 overflow-y-auto overscroll-none border-r border-glass-edge p-3 sm:w-60"
        initial={animated ? { opacity: 0, x: -32 } : false}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.8, delay: 0.25, ease: settle }}
      >
        <h2 className="px-2 text-xs text-muted max-sm:sr-only">Agents</h2>
        <nav aria-label="Agents" className="grid gap-0.5">
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              aria-current={agent.id === selected?.id ? 'page' : undefined}
              onClick={() => setSelectedId(agent.id)}
              className="flex items-center gap-2.5 rounded-xl p-2 text-left text-sm text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink max-sm:p-1"
            >
              <AgentFace agent={agent} className="size-7 text-xs" />
              <span className="min-w-0 truncate max-sm:sr-only">{agent.name}</span>
            </button>
          ))}
        </nav>
      </motion.aside>
      <section className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none">
        <div className="grid min-h-full place-items-center px-5 py-12">
          {selected ? (
            <div className="grid w-full justify-items-center gap-4 text-center">
              <AgentHero
                agent={selected}
                place="shell"
                faceClassName="size-32 text-5xl font-semibold"
              />
              <motion.p
                className="max-w-md text-sm leading-relaxed text-muted"
                initial={animated ? { opacity: 0, y: 10 } : false}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.7, delay: 0.55, ease: settle }}
              >
                {selected.description}
              </motion.p>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
