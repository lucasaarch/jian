import type { GetAgentResponse } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import type { Ref } from 'react';
import type { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { AgentFace } from '../avatar/AgentFace';
import { Veil } from '../ui/Veil';
import { Composer } from './Composer';
import { ComposerControls } from './ComposerControls';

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
  | 'controls'
  | 'retryModels'
  | 'files'
  | 'notice'
  | 'attach'
  | 'removeFile'
>;

export function ConversationFooter({
  agent,
  conversation,
  empty,
  setFooter,
  composerFocus,
  onSend,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'>;
  conversation: ComposerState;
  empty: boolean;
  setFooter: Ref<HTMLDivElement>;
  composerFocus: number;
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
            {conversation.retryModels ? (
              <button type="button" className="ml-2 underline" onClick={conversation.retryModels}>
                Try again
              </button>
            ) : null}
          </p>
        ) : null}
        <div className="pointer-events-auto">
          <Composer
            agentName={agent.name}
            focusRequest={composerFocus}
            value={conversation.draft}
            canSend={conversation.canSend}
            working={conversation.working}
            canStop={conversation.canStop}
            onChange={conversation.setDraft}
            onSend={onSend}
            onStop={conversation.cancel}
            files={conversation.files}
            notice={conversation.notice}
            onAttach={conversation.attach}
            onRemoveFile={conversation.removeFile}
          >
            <ComposerControls {...conversation.controls} />
          </Composer>
        </div>
      </div>
    </div>
  );
}
