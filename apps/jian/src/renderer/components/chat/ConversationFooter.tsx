import type { GetAgentResponse } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import type { Ref } from 'react';
import type { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { AgentFace } from '../avatar/AgentFace';
import { Veil } from '../ui/Veil';
import { Composer } from './Composer';

type ComposerState = Pick<
  ReturnType<typeof useAgentConversation>,
  | 'status'
  | 'error'
  | 'talking'
  | 'working'
  | 'draft'
  | 'canSend'
  | 'canStop'
  | 'setDraft'
  | 'cancel'
  | 'models'
  | 'modelIndex'
  | 'setModelIndex'
>;

export function ConversationFooter({
  agent,
  conversation,
  empty,
  setFooter,
  onSend,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'>;
  conversation: ComposerState;
  empty: boolean;
  setFooter: Ref<HTMLDivElement>;
  onSend: (text: string) => void;
}) {
  const still = useReducedMotion();
  const { error, status } = conversation;

  return (
    <div ref={setFooter} className={empty ? '' : 'pointer-events-none absolute inset-x-0 bottom-0'}>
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
                mood={conversation.talking ? 'talking' : conversation.working ? 'thinking' : 'idle'}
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
            onSend={onSend}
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
  );
}
