import type { GetAgentResponse } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import type { Ref } from 'react';
import type { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { AgentFace } from '../avatar/AgentFace';
import { useShell } from '../shell/shellContext';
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
  const { arriving } = useShell();
  const { error, retryModels, status } = conversation;
  const errorMessage = error ? (
    <p
      role="alert"
      className="pointer-events-auto min-w-0 truncate text-[13px] text-bad"
      title={error.message}
    >
      {error.message}
      {retryModels ? (
        <button type="button" className="ml-2 underline" onClick={retryModels}>
          Try again
        </button>
      ) : null}
    </p>
  ) : null;

  return (
    <section
      ref={setFooter}
      aria-label="Conversation composer"
      className={`${empty ? '' : 'pointer-events-none absolute inset-x-0 bottom-0'} ${arriving ? 'motion-safe:animate-[preview-in_140ms_ease-out_both]' : ''}`}
    >
      {empty ? null : <Veil edge="bottom" className="-top-11 bottom-0" />}
      <div className="relative mx-auto w-full max-w-3xl px-5 pb-5">
        <div className={`flex items-end gap-2 pl-3 select-none ${empty ? 'h-7' : ''}`}>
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
          {empty && errorMessage ? (
            <div className="min-w-0 pb-2">{errorMessage}</div>
          ) : (
            <p role="status" className="min-w-0 truncate pb-2 text-[13px] text-muted">
              {status}
            </p>
          )}
        </div>
        {!empty && errorMessage ? <div className="pb-2 pl-3">{errorMessage}</div> : null}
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
    </section>
  );
}
