'use client';

import type { OrbState } from 'thinking-orbs';
import type { Message, Profile, Run, ToolStep } from '../../lib/api';
import { agentActivity } from './activity-labels';
import { AgentLine } from './conversation/agent-line';
import { drawnBox, ImageTile } from './media';
import { attemptsText, RetryCountdown } from './retry-countdown';
import { AgentActivity } from './thought-line';

/** The orb's animation for each tool: looking things up, working with its hands, or asking. */
const toolOrbs: Record<string, OrbState> = {
  web_search: 'searching',
  fetch_url: 'searching',
  search_history: 'searching',
  search_files: 'searching',
  find_files: 'searching',
  ask_agent: 'connecting',
  list_agents: 'connecting',
  send_session_message: 'connecting',
  message_contact: 'connecting',
};

/**
 * What the agent is on, in a few words, and the orb that goes with it: the same in the list of
 * conversations and in the open one, since both read the same run.
 */
export function statusOf(
  run: Pick<Run, 'status' | 'progress'>,
  steps: ToolStep[] = [],
): {
  label: string;
  state: OrbState;
  tool: boolean;
} {
  const progress = run.progress;
  // Every run slot is held: the gateway works, and the owner should not take it for broken.
  if (run.status === 'queued' && progress?.queued)
    return { label: 'Waiting for a free slot', state: 'breathing', tool: false };
  // Waiting to try the model again outranks the tool it last used: that tool is over.
  if (run.status !== 'queued' && progress?.reconnecting)
    return { label: 'Reconnecting to the model', state: 'connecting', tool: false };
  const writing = progress?.phase === 'writing' && progress.text;
  const tool =
    progress?.phase === 'tool' || (!writing && steps.some((step) => step.status === 'running'));

  return {
    label: agentActivity(run, steps),
    state:
      run.status === 'queued'
        ? 'breathing'
        : tool
          ? (toolOrbs[progress?.tool ?? ''] ?? 'working')
          : 'composing',
    tool: Boolean(tool),
  };
}

/** How many runs hold the slots a queued run waits for. */
const slotsText = ({ working }: { working: number }) =>
  `${working} ${working === 1 ? 'run is' : 'runs are'} working`;

/** The working Thought Line of a run and the pictures it is drawing so far. */
export function LiveThought({
  agent,
  run,
  steps,
}: {
  agent?: Pick<Profile, 'name' | 'avatar'>;
  run: Pick<Run, 'status' | 'progress' | 'createdAt'>;
  steps: ToolStep[];
}) {
  const { label, tool } = statusOf(run, steps);
  const reconnecting = run.status !== 'queued' ? run.progress?.reconnecting : undefined;
  const queued = run.status === 'queued' ? run.progress?.queued : undefined;
  const mood = reconnecting
    ? 'down'
    : queued
      ? 'idle'
      : tool
        ? 'reading'
        : run.progress?.phase === 'writing' && run.progress.text
          ? 'talking'
          : 'thinking';
  return (
    <>
      <ImageDrafts steps={steps} />
      <AgentActivity
        agent={agent}
        label={label}
        mood={mood}
        {...(reconnecting
          ? { spoken: `${reconnecting.reason}, ${attemptsText(reconnecting.attempts)}` }
          : queued
            ? { spoken: slotsText(queued) }
            : {})}
        after={
          reconnecting ? (
            <RetryCountdown
              attempts={reconnecting.attempts}
              nextAt={reconnecting.nextAt}
              reason={reconnecting.reason}
            />
          ) : (
            queued && (
              <span
                className="thought-retry"
                title={`The gateway runs ${queued.slots} at once; this one starts as one ends.`}
                aria-hidden="true"
              >
                {slotsText(queued)}
              </span>
            )
          )
        }
      />
    </>
  );
}

/**
 * A frame for each picture the turn is drawing, where the answer will carry it. The finished
 * picture arrives with the answer and resolves in its own frame there.
 */
function ImageDrafts({ steps }: { steps: ToolStep[] }) {
  const drawing = steps.filter(
    (step) => step.toolName === 'generate_image' && step.status === 'running',
  );

  if (!drawing.length) return null;

  return (
    <div className="mb-3 grid min-w-0 grid-cols-1 gap-2">
      {drawing.map((step) => (
        <ImageTile key={step.toolCallId} generating box={drawnBox(step.aspectRatio)} />
      ))}
    </div>
  );
}

/**
 * Where a turn's tools go among what it said: each under the last line said before it began,
 * so the conversation reads in the order things happened. Tools from before the first line
 * head the turn. Both sides are stamped by the gateway's clock, and a line is written before
 * the tool it announces starts.
 */
export function placeSteps(steps: ToolStep[], said: Pick<Message, 'id' | 'createdAt'>[]) {
  const head: ToolStep[] = [];
  const after = new Map<string, ToolStep[]>();

  for (const step of steps) {
    const started = Date.parse(step.startedAt);
    const anchor = said.findLast((line) => Date.parse(line.createdAt) <= started);

    if (anchor) after.set(anchor.id, [...(after.get(anchor.id) ?? []), step]);
    else head.push(step);
  }

  return { head, after, first: said[0], last: said.at(-1) };
}

/** Show activity until a completed message is available in the subagent transcript. */
export function LiveTurn({
  run,
  agent,
  steps,
  children,
}: {
  run: Pick<Run, 'status' | 'progress' | 'createdAt'>;
  agent?: Pick<Profile, 'name' | 'avatar'>;
  steps: ToolStep[];
  /** The agents this turn handed work to. */
  children?: React.ReactNode;
}) {
  return (
    <AgentLine agent={agent} pending before={children}>
      <LiveThought agent={agent} run={run} steps={steps} />
    </AgentLine>
  );
}
