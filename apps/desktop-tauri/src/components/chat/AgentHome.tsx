import type { AgentSummary } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useMemo } from 'react';
import { useContextFill } from '../../hooks/useInspector';
import { useAgentModel, useCompact, useHome, useThread } from '../../hooks/useThreads';
import { blocksOf, isAsking } from '../../lib/blocks';
import { keepingPace, modelOf } from '../../lib/efforts';
import { answerKey } from '../../lib/questions';
import { activeRun, toolLabel, toolUses } from '../../lib/thread';
import { useChatStore } from '../../stores/chatStore';
import { AgentFace } from '../AgentFace';
import { AgentHero } from '../AgentHero';
import { Button } from '../Button';
import type { Mood } from '../bot/botLife';
import { Composer } from './Composer';
import { ContextRing } from './ContextRing';
import { EffortPicker } from './EffortPicker';
import { FastToggle } from './FastToggle';
import { MessageList } from './MessageList';
import { ModelPicker } from './ModelPicker';
import { useStickToEnd } from './useStickToEnd';

const settle = [0.23, 1, 0.32, 1] as const;
const NONE: never[] = [];

/** The agent's home: one conversation with it, which goes on. Or, of its work, the one opened. */
export function AgentHome({
  gatewayUrl,
  agent,
  threadId,
  entering,
  onOpenThread,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  threadId?: string;
  entering: boolean;
  onOpenThread: (threadId: string) => void;
}) {
  const home = useHome(gatewayUrl, agent.id);
  const shown = threadId ?? home.data?.id;

  return shown ? (
    <Conversation
      key={shown}
      gatewayUrl={gatewayUrl}
      agent={agent}
      threadId={shown}
      entering={entering}
      onOpenThread={onOpenThread}
    />
  ) : (
    <Empty
      agent={agent}
      entering={entering}
      waiting={home.isPending}
      error={home.error}
      onRetry={() => void home.refetch()}
    />
  );
}

function Empty({
  agent,
  entering,
  waiting,
  error,
  onRetry,
}: {
  agent: AgentSummary;
  entering: boolean;
  /** Not known yet to be empty: only an agent that just arrived is shown meanwhile. */
  waiting: boolean;
  error?: Error | null;
  onRetry?: () => void;
}) {
  const still = useReducedMotion() ?? false;
  if (waiting && !entering) return <div className="flex-1" />;

  return (
    <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto overscroll-none px-5 py-6">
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
        {error ? (
          <div role="alert" className="grid justify-items-center gap-3">
            <p className="text-sm text-bad">{error.message}</p>
            <Button type="button" size="sm" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Conversation({
  gatewayUrl,
  agent,
  threadId,
  entering,
  onOpenThread,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  threadId: string;
  entering: boolean;
  onOpenThread: (threadId: string) => void;
}) {
  const { query, chooseMachine, subagents, stopSubagent, send, answer, stop, loadOlder } =
    useThread(gatewayUrl, threadId, agent.id);
  const {
    accounts,
    failed: modelsFailed,
    chosen,
    choose,
  } = useAgentModel(gatewayUrl, agent.id, agent.canManage);
  const { data: context } = useContextFill(gatewayUrl, threadId, agent.id);
  const compact = useCompact(gatewayUrl, threadId, agent.id);
  const draft = useChatStore((store) => store.drafts[threadId] ?? '');
  const outgoing = useChatStore((store) => store.outbox[threadId]) ?? NONE;
  const speech = useChatStore((store) => store.speech[threadId] ?? '');
  const lost = useChatStore((store) => store.connection === 'lost');
  const setDraft = useChatStore((store) => store.setDraft);

  const messages = query.data?.messages ?? NONE;
  const run = query.data && activeRun(query.data);
  const latest = query.data?.runs[0];
  const failed = latest?.state === 'failed' ? latest : undefined;
  const onItsWay = outgoing.find(({ error }) => !error)?.text;
  const pending = onItsWay !== undefined;
  const working = run !== undefined;
  const uses = useMemo(() => toolUses(messages, working), [messages, working]);
  const blocks = useMemo(
    () => blocksOf(messages, uses, subagents ?? NONE, onItsWay),
    [messages, uses, subagents, onItsWay],
  );
  const arrived = useMemo(() => new Set(messages.map(({ clientKey }) => clientKey)), [messages]);
  const { setScroller, setContent, scrollToEnd } = useStickToEnd(messages[0]?.id);

  const tool = run
    ? [...uses.values()]
        .filter(({ name, outcome }) => outcome === 'working' && name !== 'ask')
        .at(-1)
    : undefined;
  const talking = speech.trim() !== '';
  const mood: Mood = run ? (talking ? 'talking' : 'thinking') : failed ? 'down' : 'idle';
  const doing = lost
    ? 'Reconnecting…'
    : !run
      ? isAsking(blocks)
        ? 'Waiting for your answer'
        : ''
      : talking
        ? ''
        : run.state === 'waiting'
          ? 'Waiting for its subagents…'
          : tool
            ? `${toolLabel(tool.name)}…`
            : 'Thinking…';

  const empty = messages.length === 0 && outgoing.length === 0 && !run && !failed;

  return (
    <>
      {empty ? (
        <Empty
          agent={agent}
          entering={entering}
          waiting={query.isPending}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div
          ref={setScroller}
          onScroll={(event) => {
            if (event.currentTarget.scrollTop < 400 && query.data?.older) loadOlder();
          }}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none [overflow-anchor:none]"
        >
          <div
            ref={setContent}
            className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end px-5 pt-2 pb-8"
          >
            <MessageList
              agent={agent}
              blocks={blocks}
              arrived={arrived}
              outgoing={outgoing}
              speech={speech}
              actions={{
                onRetry: ({ text, clientKey }) => void send(text, clientKey),
                onAnswer: (text) => {
                  scrollToEnd();
                  void send(text, answerKey());
                },
                onChooseMachine: (machine) => {
                  scrollToEnd();
                  void chooseMachine(machine);
                },
                onOpenSubagent: (subagent) => onOpenThread(subagent.threadId),
                onStopSubagent: stopSubagent,
              }}
            />
            {failed && !run && !pending ? (
              <div role="alert" className="mt-5 flex flex-wrap items-center gap-3 text-sm text-bad">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {failed.error ?? `${agent.name} could not answer.`}
                </span>
                <Button type="button" size="sm" onClick={answer}>
                  Try again
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      )}
      {query.data ? (
        <div className="mx-auto w-full max-w-3xl px-5 pb-5">
          {/* The agent itself, sat on what is written to it. */}
          <div className="flex items-end gap-2 pl-3 select-none">
            {empty ? null : (
              <motion.div layoutId="agent-face" layoutDependency="seat">
                <AgentFace
                  agent={agent}
                  pettable
                  mood={mood}
                  className="-mb-1.5 size-14 text-xl font-semibold"
                />
              </motion.div>
            )}
            <p
              role="status"
              className="min-w-0 truncate pb-2 text-[13px] text-muted first-letter:uppercase"
            >
              {doing}
            </p>
          </div>
          <Composer
            agentName={agent.name}
            value={draft}
            working={run !== undefined}
            onChange={(text) => setDraft(threadId, text)}
            onSend={(text) => {
              scrollToEnd();
              void send(text);
            }}
            onStop={() => {
              if (run) stop(run.id);
            }}
          >
            <ContextRing context={context} working={working} onSummarize={() => compact.mutate()} />
            <ModelPicker
              accounts={accounts}
              failed={modelsFailed}
              chosen={chosen}
              onChoose={(choice) => choose(keepingPace(accounts, choice, chosen))}
            />
            <EffortPicker
              model={modelOf(accounts, chosen)}
              chosen={chosen}
              onChange={(effort) => {
                if (chosen) choose({ ...chosen, effort });
              }}
            />
            <FastToggle
              model={modelOf(accounts, chosen)}
              chosen={chosen}
              onChange={(fast) => {
                if (chosen) choose({ ...chosen, fast });
              }}
            />
          </Composer>
        </div>
      ) : null}
    </>
  );
}
