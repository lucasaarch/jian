import type { GetAgentResponse } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { AgentFace } from '../AgentFace';
import { AgentHero } from '../AgentHero';
import { Button } from '../Button';
import { Composer } from '../chat/Composer';
import { useAgentConversation } from '../chat/useAgentConversation';
import { useHeight } from '../chat/useHeight';
import { useStickToEnd } from '../chat/useStickToEnd';
import { Veil } from '../Veil';

const settle = [0.23, 1, 0.32, 1] as const;

export function AgentPage({
  gatewayId,
  agent,
  conversationId,
  onOpenConversation,
}: {
  gatewayId: string;
  agent: Pick<GetAgentResponse, 'id' | 'name' | 'avatar' | 'description'>;
  conversationId: string | null;
  onOpenConversation: (conversationId: string) => void;
}) {
  const conversation = useAgentConversation(
    gatewayId,
    agent.id,
    conversationId,
    onOpenConversation,
  );
  const { history, loading, messages, error, status } = conversation;
  const still = useReducedMotion();
  const empty = messages.length === 0;
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const footerHeight = useHeight(footer);
  const { setScroller, setContent, scrollToEnd } = useStickToEnd(messages[0]?.id);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {loading ? (
        <ConversationSkeleton />
      ) : empty ? (
        <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto overscroll-none px-5 py-6">
          <div className="grid w-full justify-items-center gap-4 text-center">
            <AgentHero agent={agent} faceClassName="size-32 text-5xl font-semibold" />
            {agent.description ? (
              <motion.p
                className="max-w-md text-sm leading-relaxed text-muted select-none"
                initial={still ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.7, ease: settle }}
              >
                {agent.description}
              </motion.p>
            ) : null}
            {history.isError ? (
              <div role="alert" className="grid justify-items-center gap-3">
                <p className="text-sm text-bad">{history.error.message}</p>
                <Button type="button" size="sm" onClick={() => void history.refetch()}>
                  Try again
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <motion.div
          ref={setScroller}
          initial={still ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className="under-toolbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none [overflow-anchor:none]"
        >
          <div
            ref={setContent}
            className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end px-5 pt-9"
          >
            <div role="log" aria-label="Conversation" className="grid grid-cols-1 gap-5">
              {messages.map(({ id, role, text }) => (
                <p
                  key={id}
                  className={`min-w-0 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] ${role === 'user' ? 'max-w-[85%] justify-self-end rounded-3xl bg-glass-press px-4 py-2' : ''}`}
                >
                  {text}
                </p>
              ))}
            </div>
            <div aria-hidden="true" className="h-11 shrink-0" />
            <div aria-hidden="true" className="shrink-0" style={{ height: footerHeight }} />
          </div>
        </motion.div>
      )}
      {history.isError && !history.data ? null : (
        <div
          ref={setFooter}
          className={empty ? '' : 'pointer-events-none absolute inset-x-0 bottom-0'}
        >
          {empty ? null : <Veil edge="bottom" className="-top-11 bottom-0" />}
          <div className="relative mx-auto w-full max-w-3xl px-5 pb-5">
            <div className="flex items-end gap-2 pl-3 select-none">
              {empty ? null : (
                <motion.div
                  layoutId="agent-face"
                  layoutDependency="seat"
                  transition={still ? { layout: { duration: 0 } } : undefined}
                  className="pointer-events-auto"
                >
                  <AgentFace
                    agent={agent}
                    pettable
                    mood={
                      conversation.talking ? 'talking' : conversation.working ? 'thinking' : 'idle'
                    }
                    className="-mb-1.5 size-14 text-xl font-semibold"
                  />
                </motion.div>
              )}
              <p role="status" className="min-w-0 truncate pb-2 text-[13px] text-muted">
                {status}
              </p>
            </div>
            {error ? (
              <p role="alert" className="pointer-events-auto pb-2 pl-3 text-[13px] text-bad">
                {error.message}
              </p>
            ) : null}
            <div className="pointer-events-auto">
              <Composer
                agentName={agent.name}
                value={conversation.draft}
                canSend={conversation.canSend}
                working={conversation.working}
                canStop={conversation.canStop}
                onChange={conversation.setDraft}
                onSend={(text) => {
                  scrollToEnd();
                  conversation.submit(text);
                }}
                onStop={conversation.cancel}
              >
                {conversation.models.length ? (
                  <select
                    aria-label="Model"
                    value={conversation.modelIndex}
                    onChange={(event) => conversation.setModelIndex(event.currentTarget.value)}
                    className="h-8 min-w-0 max-w-60 rounded-full border border-glass-edge bg-glass px-3 text-xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <option value="" disabled>
                      Choose a model
                    </option>
                    {conversation.models.map(({ accountId, modelId, label }, index) => (
                      <option key={`${accountId}:${modelId}`} value={index}>
                        {label}
                      </option>
                    ))}
                  </select>
                ) : null}
              </Composer>
            </div>
          </div>
        </div>
      )}
    </div>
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
