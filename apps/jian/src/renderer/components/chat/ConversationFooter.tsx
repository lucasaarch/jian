import type { GetAgentResponse } from '@jian/protocol';
import type { ReactNode, Ref } from 'react';
import type { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { useShell } from '../shell/shellContext';
import { Veil } from '../ui/Veil';
import { Composer } from './Composer';
import { ComposerControls } from './ComposerControls';
import { ConversationStatus } from './ConversationStatus';

type ComposerState = Pick<
  ReturnType<typeof useAgentConversation>,
  | 'status'
  | 'error'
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
  microphone,
  context,
  audioError,
  audioBusy,
  liveInput,
  conversation,
  empty,
  setFooter,
  composerFocus,
  onSend,
}: {
  agent: Pick<GetAgentResponse, 'name'>;
  microphone: ReactNode;
  context?: ReactNode;
  audioError: string;
  audioBusy: boolean;
  liveInput?: { canSend: boolean; notice?: string };
  conversation: ComposerState;
  empty: boolean;
  setFooter: Ref<HTMLDivElement>;
  composerFocus: number;
  onSend: (text: string) => void;
}) {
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
      {empty ? null : (
        <Veil
          edge="bottom"
          className="-top-(--composer-gap) bottom-0"
          fadeLength="calc(var(--composer-gap) + 0.875rem)"
        />
      )}
      <div className="relative mx-auto w-full max-w-3xl px-5 pb-5">
        {audioError ? (
          <p role="alert" className="pb-2 pl-3 text-[13px] text-bad">
            {audioError}
          </p>
        ) : null}
        {errorMessage ? <div className="pb-2 pl-3">{errorMessage}</div> : null}
        {status && !errorMessage ? (
          <ConversationStatus status={status} className="h-7 mx-3" />
        ) : null}
        {context ? <div className="pointer-events-auto pb-2">{context}</div> : null}
        <div className="pointer-events-auto">
          <Composer
            agentName={agent.name}
            focusRequest={composerFocus}
            value={conversation.draft}
            canSend={liveInput?.canSend ?? conversation.canSend}
            working={audioBusy || (!liveInput && conversation.working)}
            canStop={!liveInput && conversation.canStop}
            onChange={conversation.setDraft}
            onSend={onSend}
            onStop={conversation.cancel}
            files={conversation.files}
            notice={liveInput ? liveInput.notice : conversation.notice}
            microphone={microphone}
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
