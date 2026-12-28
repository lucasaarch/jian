'use client';

import { ArrowUpRight, Bot } from 'lucide-react';
import { createContext, type RefObject, useContext, useEffect, useRef, useState } from 'react';
import type { Message, ModelSelection, Subagent } from '../../lib/api';
import { useCrew } from '../../lib/stores/crew';
import { statusOf } from './progress';
import { statusLabels } from './status';
import { WorkMark } from './thought-line';

const tierNames = {
  light: 'Light',
  standard: 'Standard',
  deep: 'Deep',
  premium: 'Premium',
} as const;

export const active = (agent: Subagent) => agent.status === 'queued' || agent.status === 'running';

/** A model id read as a name when the provider gave none: `claude-opus-5-5` as Claude Opus 5.5. */
export function prettyModel(id: string) {
  return id
    .split(/[-_]/)
    .reduce<string[]>((words, part) => {
      const previous = words.at(-1);
      // A version written in parts, 5-5, is read as one: 5.5.
      if (/^\d+$/.test(part) && previous && /^\d+(\.\d+)*$/.test(previous)) {
        words[words.length - 1] = `${previous}.${part}`;
      } else {
        words.push(/^gpt$/i.test(part) ? 'GPT' : `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`);
      }
      return words;
    }, [])
    .join(' ');
}

/**
 * How the conversation names a model. The page that knows the providers' lists gives the name
 * each provider reports; without it the id is read as a name.
 */
export const ModelNames = createContext<(selection: ModelSelection) => string>((selection) =>
  prettyModel(selection.modelId),
);

/** Minutes and seconds from one moment to another, in ms since the epoch: 3:07. */
const between = (from: number, to: number) => {
  const seconds = Math.max(0, Math.floor((to - from) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/** Minutes and seconds since the agent started, running while it works. */
export function Elapsed({
  agent,
  className = 'crew-time',
}: {
  agent: Subagent;
  className?: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const start = Date.parse(agent.createdAt);
  const working = active(agent);

  // Written straight into the text each second, so the card does not render for a clock.
  useEffect(() => {
    if (!working) return;
    const id = setInterval(() => {
      if (element.current) element.current.textContent = between(start, Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [working, start]);

  return (
    <span ref={element} className={className}>
      {between(start, working ? Date.now() : Date.parse(agent.updatedAt))}
    </span>
  );
}

/**
 * Every state keeps a single status line, including the outcome, so cards never shrink. The
 * badge of agents at work says the same, so both read alike.
 */
export function nowOf(agent: Subagent) {
  if (agent.status === 'queued')
    return agent.progress?.queued ? 'Waiting for a free slot' : 'Waiting to start';
  if (agent.status === 'running') return statusOf(agent).label;
  if (agent.status === 'completed') return 'Completed';
  return agent.error ?? statusLabels[agent.status];
}

export function TierChip({ tier }: { tier?: Subagent['tier'] }) {
  if (!tier) return null;
  return (
    <span className="tier-chip" data-tier={tier}>
      <i aria-hidden="true" />
      {tierNames[tier]}
    </span>
  );
}

/** One agent this turn handed work to: who, on what model, doing what, for how long. */
function AgentBubble({ agent, live }: { agent: Subagent; live?: boolean }) {
  const [enter] = useState(live);
  const following = useCrew((state) => state.following);
  const follow = useCrew((state) => state.follow);
  const close = useCrew((state) => state.close);
  const modelName = useContext(ModelNames);
  const working = active(agent);
  const failed = !working && agent.status !== 'completed';
  const status = nowOf(agent);

  return (
    <button
      type="button"
      className="answer-bubble crew-card"
      data-enter={enter || undefined}
      data-state={working ? 'working' : failed ? 'failed' : 'done'}
      aria-pressed={following === agent.runId}
      onClick={(event) =>
        following === agent.runId ? close() : follow(agent.runId, event.currentTarget)
      }
    >
      <span className="crew-card-top">
        <span className="sr-only">Subagent</span>
        <Bot size={16} aria-hidden="true" className="w-5 shrink-0 text-muted" />
        <strong title={agent.name}>{agent.name}</strong>
        <Elapsed agent={agent} />
        <ArrowUpRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
      </span>
      <span className="crew-foot">
        <WorkMark working={working} failed={failed} orb={statusOf(agent).state} />
        <span className="crew-now" title={status}>
          {status}
        </span>
        <TierChip tier={agent.tier} />
        {agent.modelSelection && (
          <span className="crew-model">{modelName(agent.modelSelection)}</span>
        )}
      </span>
    </button>
  );
}

/** The agents one turn handed work to, in the order they started. */
export function CrewBubbles({ agents, live }: { agents: Subagent[]; live?: boolean }) {
  if (!agents.length) return null;
  const working = agents.filter(active).length;
  const completed = agents.filter((agent) => agent.status === 'completed').length;
  const failed = agents.filter((agent) => agent.status === 'failed').length;
  const summary = [
    working && `${working} working`,
    completed && `${completed} completed`,
    failed && `${failed} failed`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <section className="crew" aria-label="Agents">
      {agents.length > 1 && (
        <p className="crew-head">
          <strong>{agents.length} agents</strong>
          {summary && <span>{summary}</span>}
        </p>
      )}
      <div className="crew-cards">
        {agents.map((agent) => (
          <AgentBubble key={agent.runId} agent={agent} live={live} />
        ))}
      </div>
    </section>
  );
}

/**
 * The gateway hands a finished agent's report back as a message in the conversation, written
 * for the agent that reads it: `Subagent "name" (role) finished.`, then `Run <id> status: …`.
 * It is the agent's mail, not the owner's words, and the agent's card already says it ended, so
 * the conversation does not show it. The run id ties it to an agent of this conversation; text
 * that only looks like a report stays a message.
 */
export function reportOf(message: Pick<Message, 'role' | 'content'>, agents: Subagent[]) {
  if (message.role !== 'user') return undefined;
  if (!/^Subagent "[^"\n]*" \((?:execute|review)\) finished\./.test(message.content)) {
    return undefined;
  }

  return agents.find((agent) => message.content.includes(`\nRun ${agent.runId} status: `));
}

/** A spawn belongs before the first answer written after it, never at a turn's arbitrary end. */
export function placeCrew(agents: Subagent[], answers: Message[]) {
  const before = new Map<string, Subagent[]>();
  const tail = new Map<string, Subagent[]>();
  for (const agent of agents) {
    const next = answers.find(
      (message) =>
        message.runId === agent.parentRunId &&
        Date.parse(message.createdAt) >= Date.parse(agent.createdAt),
    );
    const target = next ? before : tail;
    const key = next?.id ?? agent.parentRunId;
    target.set(key, [...(target.get(key) ?? []), agent]);
  }
  return { before, tail };
}

/**
 * In on open, and back to what opened it on close, so the keyboard does not lose its place.
 * Escape closes. `shown` is what the drawer shows, undefined while it shows nothing.
 */
export function useDrawerFocus(
  shown: string | undefined,
  closer: RefObject<HTMLElement | null>,
  quiet?: RefObject<boolean>,
) {
  const close = useCrew((state) => state.close);

  useEffect(() => {
    if (!shown) return;
    // Quiet where the drawer opened by itself, as on an Artifact being written: the owner may be
    // typing in the composer.
    if (!quiet?.current) closer.current?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', keys);

    return () => {
      document.removeEventListener('keydown', keys);
      useCrew.getState().opener?.focus({ preventScroll: true });
    };
  }, [shown, close, closer, quiet]);
}
