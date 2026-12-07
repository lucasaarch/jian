import type { ActivityKind, AgentSummary } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useMemo, useState } from 'react';
import { useFiles } from '../../hooks/useFiles';
import { useAgentModel, useContextFill, useHome, useThread } from '../../hooks/useThreads';
import { blocksOf, isAsking } from '../../lib/blocks';
import { keepingPace, modelOf } from '../../lib/efforts';
import { sentence } from '../../lib/format';
import { answerKey } from '../../lib/questions';
import { activeRun, toolLabel, toolUses } from '../../lib/thread';
import { isTalking, useChatStore } from '../../stores/chatStore';
import { AgentFace } from '../AgentFace';
import { AgentHero } from '../AgentHero';
import { Button } from '../Button';
import type { Mood } from '../bot/botLife';
import { Veil } from '../Veil';
import { Composer } from './Composer';
import { ContextRing } from './ContextRing';
import { DropZone } from './DropZone';
import { EffortPicker } from './EffortPicker';
import { FastToggle } from './FastToggle';
import { MessageList } from './MessageList';
import { ModelPicker } from './ModelPicker';
import { useHeight } from './useHeight';
import { useStickToEnd } from './useStickToEnd';

const settle = [0.23, 1, 0.32, 1] as const;
const NONE: never[] = [];

/** What the agent is at, or just ended, besides answering. */
const notes: Partial<Record<ActivityKind, string>> = {
  summarizing: 'Summarizing the conversation…',
  summarized: 'Conversation summarized',
  nothing_to_summarize: 'Nothing to summarize yet',
  not_summarized: 'The conversation could not be summarized',
  retrying: 'The provider is busy. Trying again…',
  standard_speed: 'Fast is not available now. Answering at the usual speed',
};

/** The agent's home: one conversation with it, which goes on. Or, of its work, the one opened. */
export function AgentHome({
  gatewayUrl,
  agent,
  threadId,
  entering,
  onOpenThread,
  onOpenArtifact,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  threadId?: string;
  entering: boolean;
  onOpenThread: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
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
      onOpenArtifact={onOpenArtifact}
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

function ConversationSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading messages"
      aria-busy="true"
      className="under-toolbar min-h-0 flex-1 overflow-hidden"
    >
      <span className="sr-only">Loading messages…</span>
      <div
        className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end gap-6 px-5 pt-9 pb-8 motion-safe:animate-pulse"
        aria-hidden="true"
      >
        <div className="ml-auto h-12 w-2/3 max-w-md rounded-2xl bg-glass-press" />
        <div className="grid gap-3">
          <div className="h-3 w-4/5 rounded bg-glass-press" />
          <div className="h-3 w-full rounded bg-glass-press" />
          <div className="h-3 w-3/5 rounded bg-glass-press" />
        </div>
        <div className="ml-auto h-10 w-1/2 max-w-sm rounded-2xl bg-glass-press" />
      </div>
    </div>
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
  if (waiting) return <ConversationSkeleton />;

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
  onOpenArtifact,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  threadId: string;
  entering: boolean;
  onOpenThread: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const {
    query,
    compacting,
    compact,
    chooseMachine,
    subagents,
    stopSubagent,
    send,
    edit,
    remove,
    answer,
    stop,
    loadOlder,
  } = useThread(gatewayUrl, threadId, agent.id);
  const { accounts, failed: modelsFailed, chosen, choose } = useAgentModel(gatewayUrl, agent.id);
  const { files, add, remove: removeFile } = useFiles(gatewayUrl, threadId);
  const model = modelOf(accounts, chosen);
  // A model that says nothing of what it reads is taken to read them.
  const blind =
    model !== undefined &&
    model.inputModalities.length > 0 &&
    !model.inputModalities.includes('image') &&
    files.some(({ sent }) => sent?.kind === 'image');
  const { data: context } = useContextFill(gatewayUrl, threadId, agent.id);

  const draft = useChatStore((store) => store.drafts[threadId] ?? '');
  const outgoing = useChatStore((store) => store.outbox[threadId]) ?? NONE;
  const heard = useChatStore((store) => store.speech[threadId]);
  const voiced = useChatStore((store) => store.voiced);
  const noted = useChatStore((store) => store.doing[threadId]);
  const task = useChatStore((store) => store.tasks[threadId]);
  const [writing, setWriting] = useState(false);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const footerHeight = useHeight(footer);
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
  const talking = isTalking(heard) || writing;
  // Once the message it became is here, it is that one.
  const speech = messages.some(({ id }) => id === heard?.messageId) ? undefined : heard;
  const note = compacting ? 'summarizing' : noted;
  const summarizing = note === 'summarizing';
  // What it says is still being written a little after it was all heard.
  const mood: Mood = talking
    ? 'talking'
    : summarizing || run
      ? 'thinking'
      : failed
        ? 'down'
        : 'idle';
  const doing = lost
    ? 'Reconnecting…'
    : note
      ? (notes[note] ?? '')
      : !run
        ? isAsking(blocks)
          ? 'Waiting for your answer'
          : ''
        : talking
          ? ''
          : run.state === 'waiting'
            ? 'Waiting for its subagents…'
            : task
              ? `${task}…`
              : tool
                ? `${toolLabel(tool.name)}…`
                : 'Thinking…';

  const empty = messages.length === 0 && outgoing.length === 0 && !run && !failed;

  return (
    <DropZone
      label={`Drop to send to ${agent.name}`}
      onDrop={add}
      className="flex min-h-0 flex-1 flex-col"
    >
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
          className="under-toolbar min-h-0 flex-1 animate-[preview-in_180ms_ease-out] overflow-x-hidden overflow-y-auto overscroll-none motion-reduce:animate-none [overflow-anchor:none]"
        >
          <div
            ref={setContent}
            className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end px-5 pt-9"
          >
            <MessageList
              gatewayUrl={gatewayUrl}
              threadId={threadId}
              agent={agent}
              blocks={blocks}
              arrived={arrived}
              outgoing={outgoing}
              speech={speech}
              voiced={voiced}
              working={working || pending}
              onWriting={setWriting}
              actions={{
                onRetry: ({ text, clientKey, files: kept }) => void send(text, clientKey, kept),
                onAnswer: (text) => {
                  scrollToEnd();
                  void send(text, answerKey());
                },
                onChooseMachine: (machine) => {
                  scrollToEnd();
                  return chooseMachine(machine);
                },
                onEdit: edit,
                onDelete: remove,
                onOpenArtifact,
                onOpenSubagent: (subagent) => onOpenThread(subagent.threadId),
                onStopSubagent: stopSubagent,
              }}
            />
            {failed && !run && !pending ? (
              <div role="alert" className="mt-5 flex flex-wrap items-center gap-3 text-sm text-bad">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {failed.error ? sentence(failed.error) : `${agent.name} could not answer.`}
                </span>
                <Button type="button" size="sm" onClick={answer}>
                  Try again
                </Button>
              </div>
            ) : null}
            {/* What is last in it ends where the veil of the composer begins: it is never under it. */}
            <div aria-hidden="true" className="h-11 shrink-0" />
            <div aria-hidden="true" className="shrink-0" style={{ height: footerHeight }} />
          </div>
        </div>
      )}
      {query.data || query.isPending ? (
        <div
          ref={setFooter}
          className={empty ? '' : 'pointer-events-none absolute inset-x-0 bottom-0'}
        >
          {empty ? null : <Veil edge="bottom" className="-top-11 bottom-0" />}
          <div className="relative mx-auto w-full max-w-3xl px-5 pb-5">
            {/* The agent itself, sat on what is written to it. */}
            <div className="flex items-end gap-2 pl-3 select-none">
              {empty ? null : (
                <motion.div
                  layoutId="agent-face"
                  layoutDependency="seat"
                  className="pointer-events-auto"
                >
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
            <div className="pointer-events-auto">
              <Composer
                agentName={agent.name}
                value={draft}
                canSend={!query.isPending}
                working={run !== undefined}
                onChange={(text) => setDraft(threadId, text)}
                files={files}
                notice={
                  blind
                    ? `${model?.name ?? 'This model'} does not read images: it is only told that they are there.`
                    : undefined
                }
                onAttach={add}
                onRemoveFile={removeFile}
                onSend={(text) => {
                  scrollToEnd();
                  const ready = files.flatMap(({ sent }) => (sent ? [sent] : []));
                  useChatStore.getState().takeFiles(
                    threadId,
                    files.map(({ key }) => key),
                  );
                  void send(text, undefined, ready);
                }}
                onStop={() => {
                  if (run) stop(run.id);
                }}
              >
                <ContextRing
                  context={context}
                  working={working || summarizing}
                  onSummarize={compact}
                />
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
          </div>
        </div>
      ) : null}
    </DropZone>
  );
}
