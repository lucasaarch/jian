import type { AgentSummary } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useNavigation } from '../hooks/useNavigation';
import { AgentFace } from './AgentFace';
import { AgentHero } from './AgentHero';
import { HistoryButtons } from './shell/HistoryButtons';
import { Shell } from './shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from './shell/slots';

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
  const navigation = useNavigation(initialAgentId ?? agents[0]?.id ?? '');
  const selected = agents.find((agent) => agent.id === navigation.place) ?? agents[0];

  return (
    <Shell entering={entering}>
      <Sidebar>
        <AgentList agents={agents} selectedId={selected?.id} onSelect={navigation.go} />
      </Sidebar>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      {selected ? <AgentHome agent={selected} entering={entering} /> : null}
    </Shell>
  );
}

function AgentList({
  agents,
  selectedId,
  onSelect,
}: {
  agents: AgentSummary[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <nav
      aria-label="Agents"
      className="grid flex-1 content-start gap-0.5 overflow-y-auto overscroll-none p-2 select-none"
    >
      {agents.map((agent) => (
        <button
          key={agent.id}
          type="button"
          aria-current={agent.id === selectedId ? 'page' : undefined}
          onClick={() => onSelect(agent.id)}
          className="flex items-center gap-2.5 rounded-xl p-2 text-left text-sm text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink"
        >
          <AgentFace agent={agent} className="size-7 text-xs" />
          <span className="min-w-0 truncate">{agent.name}</span>
        </button>
      ))}
    </nav>
  );
}

function AgentHome({ agent, entering }: { agent: AgentSummary; entering: boolean }) {
  const still = useReducedMotion() ?? false;

  return (
    <>
      <ToolbarItem placement="principal">
        <span className="pointer-events-none truncate text-[13px] text-muted">{agent.name}</span>
      </ToolbarItem>
      <Inspector>
        <AgentDetails agent={agent} />
      </Inspector>
      <motion.div layoutScroll className="flex-1 overflow-x-hidden overflow-y-auto overscroll-none">
        <div className="grid min-h-full place-items-center px-5 pt-1 pb-12">
          <div className="grid w-full justify-items-center gap-4 text-center">
            <AgentHero agent={agent} place="shell" faceClassName="size-32 text-5xl font-semibold" />
            <motion.p
              className="max-w-md text-sm leading-relaxed text-muted select-none"
              initial={entering && !still ? { opacity: 0, y: 10 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, delay: 0.55, ease: settle }}
            >
              {agent.description}
            </motion.p>
          </div>
        </div>
      </motion.div>
    </>
  );
}

function AgentDetails({ agent }: { agent: AgentSummary }) {
  return (
    <>
      <ToolbarItem placement="start">
        <span className="pointer-events-none truncate text-[13px] text-muted">Details</span>
      </ToolbarItem>
      <dl className="grid flex-1 content-start gap-5 overflow-y-auto overscroll-none px-4 pt-1 pb-6 text-sm leading-relaxed [&_dt]:mb-1 [&_dt]:text-xs [&_dt]:text-muted">
        <div>
          <dt>Description</dt>
          <dd>{agent.description || 'None yet.'}</dd>
        </div>
        {agent.instructions ? (
          <div>
            <dt>Instructions</dt>
            <dd className="whitespace-pre-line [overflow-wrap:anywhere]">{agent.instructions}</dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}
