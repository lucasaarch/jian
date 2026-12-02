import type { AgentSummary, ThreadSummary } from '@jian/protocol';
import { useMemo, useState } from 'react';
import { useFiles } from '../../hooks/useFiles';
import { useAccount, useThread } from '../../hooks/useThreads';
import { blocksOf } from '../../lib/blocks';
import { addressed, membersOf } from '../../lib/groups';
import { answerKey } from '../../lib/questions';
import { isActive, toolUses } from '../../lib/thread';
import { isTalking, useChatStore } from '../../stores/chatStore';
import { AgentFace } from '../AgentFace';
import { Veil } from '../Veil';
import { Composer } from './Composer';
import { DropZone } from './DropZone';
import { MessageList } from './MessageList';
import { useHeight } from './useHeight';
import { useStickToEnd } from './useStickToEnd';

const NONE: never[] = [];

/**
 * A conversation with several of the owner's agents. The agents named with `@` answer, or the
 * one that spoke last when nobody is named (see `addressed`); the others see it and may speak
 * up on their own. Each agent keeps its own memory: only this conversation is shared.
 */
export function GroupConversation({
  gatewayUrl,
  group,
  agents,
  onOpenArtifact,
}: {
  gatewayUrl: string;
  group: ThreadSummary;
  agents: AgentSummary[];
  onOpenArtifact: (artifactId: string) => void;
}) {
  const members = membersOf(group, agents);
  const first = members[0];
  const { query, send, edit, remove, stop, loadOlder, subagents, stopSubagent } = useThread(
    gatewayUrl,
    group.id,
    first?.id ?? '',
  );
  const account = useAccount(gatewayUrl);
  const { files, add, remove: removeFile } = useFiles(gatewayUrl, group.id);
  const draft = useChatStore((store) => store.drafts[group.id] ?? '');
  const outgoing = useChatStore((store) => store.outbox[group.id]) ?? NONE;
  const heard = useChatStore((store) => store.speech[group.id]);
  const voiced = useChatStore((store) => store.voiced);
  const setDraft = useChatStore((store) => store.setDraft);
  const [, setWriting] = useState(false);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const footerHeight = useHeight(footer);

  const messages = query.data?.messages ?? NONE;
  const going = query.data?.runs.filter(isActive) ?? NONE;
  const working = going.length > 0;
  const pending = outgoing.some(({ error }) => !error);
  const uses = useMemo(() => toolUses(messages, working), [messages, working]);
  const blocks = useMemo(
    () => blocksOf(messages, uses, subagents ?? NONE, undefined),
    [messages, uses, subagents],
  );
  const arrived = useMemo(() => new Set(messages.map(({ clientKey }) => clientKey)), [messages]);
  const { setScroller, setContent, scrollToEnd } = useStickToEnd(messages[0]?.id);
  const speech = messages.some(({ id }) => id === heard?.messageId) ? undefined : heard;

  if (!first)
    return (
      <p className="grid flex-1 place-items-center p-6 text-sm text-muted">
        Nobody in this group is left to answer. Add an agent from the group's menu.
      </p>
    );

  const sendText = (text: string, key?: string, kept = files.flatMap(({ sent }) => sent ?? [])) => {
    scrollToEnd();
    const { to, text: written } = addressed(text, members, messages);
    void send(
      written,
      key,
      kept,
      to.map(({ id }) => id),
    );
  };

  return (
    <DropZone
      label={`Drop to send to ${group.title || 'the group'}`}
      onDrop={add}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div
        ref={setScroller}
        onScroll={(event) => {
          if (event.currentTarget.scrollTop < 400 && query.data?.older) loadOlder();
        }}
        className="under-toolbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none [overflow-anchor:none]"
      >
        <div
          ref={setContent}
          className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end px-5 pt-9"
        >
          {messages.length === 0 && outgoing.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted select-none">
              Write to the group. Name an agent with @ to have it answer.
            </p>
          ) : (
            <MessageList
              gatewayUrl={gatewayUrl}
              threadId={group.id}
              agent={first}
              speakers={members}
              blocks={blocks}
              arrived={arrived}
              outgoing={outgoing}
              speech={speech}
              voiced={voiced}
              account={account}
              working={working || pending}
              onWriting={setWriting}
              actions={{
                onRetry: ({ text, clientKey, files: kept }) => sendText(text, clientKey, kept),
                onAnswer: (text) =>
                  void send(
                    text,
                    answerKey(),
                    [],
                    addressed('', members, messages).to.map(({ id }) => id),
                  ),
                onChooseMachine: async () => {},
                onEdit: edit,
                onDelete: remove,
                onOpenArtifact,
                onOpenSubagent: () => {},
                onStopSubagent: stopSubagent,
              }}
            />
          )}
          <div aria-hidden="true" className="h-11 shrink-0" />
          <div aria-hidden="true" className="shrink-0" style={{ height: footerHeight }} />
        </div>
      </div>
      <div ref={setFooter} className="pointer-events-none absolute inset-x-0 bottom-0">
        <Veil edge="bottom" className="-top-11 bottom-0" />
        <div className="relative mx-auto w-full max-w-3xl px-5 pb-5">
          <ul
            aria-label="Members"
            className="pointer-events-auto flex flex-wrap items-center gap-1.5 pb-2 pl-1 select-none"
          >
            {members.map((agent) => (
              <li key={agent.id}>
                <button
                  type="button"
                  title={`Name ${agent.name}`}
                  onClick={() =>
                    setDraft(
                      group.id,
                      `${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}@${agent.name} `,
                    )
                  }
                  className="flex h-7 items-center gap-1.5 rounded-full pr-2.5 pl-1 text-xs text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <AgentFace
                    agent={agent}
                    mood={going.some(({ agentId }) => agentId === agent.id) ? 'thinking' : 'idle'}
                    className="size-5 text-[9px]"
                  />
                  {agent.name}
                </button>
              </li>
            ))}
            {isTalking(heard) ? <li className="sr-only">Writing</li> : null}
          </ul>
          <div className="pointer-events-auto">
            <Composer
              agentName={group.title || 'the group'}
              value={draft}
              working={working}
              onChange={(text) => setDraft(group.id, text)}
              files={files}
              onAttach={add}
              onRemoveFile={removeFile}
              onSend={(text) => {
                const ready = files.flatMap(({ sent }) => (sent ? [sent] : []));
                useChatStore.getState().takeFiles(
                  group.id,
                  files.map(({ key }) => key),
                );
                sendText(text, undefined, ready);
              }}
              onStop={() => {
                for (const run of going) stop(run.id);
              }}
            />
          </div>
        </div>
      </div>
    </DropZone>
  );
}
